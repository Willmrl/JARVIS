const { EventEmitter } = require('events');

function compactAutonomousResult(result) {
  if (!result || typeof result !== 'object') {
    return result;
  }
  const recentSteps = Array.isArray(result.history)
    ? result.history.slice(-8).map((h) => ({
        step: h.step,
        action: h.action,
        params: h.params || '',
        status: h.status || '',
      }))
    : [];
  return {
    status:
      result.status || (result.completed ? 'COMPLETED_AND_VERIFIED' : 'INCOMPLETE_OR_FAILED'),
    completed: Boolean(result.completed),
    verified: Boolean(result.verified),
    aborted: Boolean(result.aborted),
    summary: result.summary || result.reason || '',
    ...(result.missing ? { missing: result.missing } : {}),
    ...(result.verifiedEvidence ? { verifiedEvidence: result.verifiedEvidence } : {}),
    ...(result.incompleteWarning ? { incompleteWarning: result.incompleteWarning } : {}),
    ...(result.error ? { error: result.error } : {}),
    stepsTaken: result.stepsTaken || recentSteps.length,
    recentSteps,
  };
}

class ComputerUseBroker extends EventEmitter {
  /**
   * Coordinates single-owner background execution, callId/session binding,
   * cancellation, and offline delivery for autonomous screen tasks.
   */
  constructor({ toolExecutor = null } = {}) {
    super();
    this.toolExecutor = toolExecutor;
    this.activeTask = null;
  }

  hasActiveTask() {
    return Boolean(this.activeTask);
  }

  getActiveTaskInfo() {
    if (!this.activeTask) return null;
    return {
      callId: this.activeTask.callId,
      goal: this.activeTask.goal,
      startedAt: this.activeTask.startedAt,
      cancelled: this.activeTask.cancelled,
    };
  }

  startLiveTask({
    callId,
    args = {},
    session = null,
    isSessionActive = () => false,
    sendIntermediate = null,
    sendFinal = null,
    onOfflineResult = null,
  } = {}) {
    if (this.activeTask) {
      return {
        accepted: false,
        busy: true,
        result: {
          status: 'BUSY',
          completed: false,
          verified: false,
          error: 'Zaten calisan bir otonom ekran gorevi var.',
        },
      };
    }

    const goal = String(args?.goal || '').trim();
    const task = {
      callId,
      session,
      goal,
      startedAt: Date.now(),
      cancelled: false,
      delivered: false,
      sessionClosed: false,
      promise: null,
    };
    this.activeTask = task;
    this.emit('task-started', { callId, goal });

    if (typeof sendIntermediate === 'function' && isSessionActive(session)) {
      try {
        sendIntermediate({
          id: callId,
          name: 'autonomous_screen_task',
          response: {
            result: {
              status: 'STARTED',
              accepted: true,
              goal,
            },
          },
          willContinue: true,
        });
      } catch {
        // Ignore intermediate ack failure; final delivery checks session state again.
      }
    }

    const execPromise = Promise.resolve()
      .then(() => {
        if (!this.toolExecutor || typeof this.toolExecutor.execute !== 'function') {
          throw new Error('ToolExecutor bagli degil.');
        }
        return this.toolExecutor.execute('autonomous_screen_task', args);
      })
      .catch((err) => ({
        status: 'INCOMPLETE_OR_FAILED',
        completed: false,
        verified: false,
        aborted: task.cancelled,
        summary: err?.message || String(err),
        error: err?.message || String(err),
      }))
      .then((rawResult) => {
        if (this.activeTask === task) {
          this.activeTask = null;
        }
        if (task.cancelled || task.delivered) {
          this.emit('task-finished', { callId, cancelled: true });
          return rawResult;
        }
        task.delivered = true;

        const compacted = compactAutonomousResult(rawResult);
        let deliveredToSession = false;
        if (
          !task.sessionClosed &&
          typeof isSessionActive === 'function' &&
          isSessionActive(session) &&
          typeof sendFinal === 'function'
        ) {
          try {
            sendFinal({
              id: callId,
              name: 'autonomous_screen_task',
              response: { result: compacted },
              willContinue: false,
              scheduling: 'WHEN_IDLE',
            });
            deliveredToSession = true;
          } catch {
            deliveredToSession = false;
          }
        }

        if (!deliveredToSession && typeof onOfflineResult === 'function') {
          Promise.resolve(
            onOfflineResult({
              name: 'autonomous_screen_task',
              result: compacted,
              callId,
            })
          ).catch(() => {});
        }

        this.emit('task-finished', {
          callId,
          cancelled: false,
          deliveredToSession,
          result: compacted,
        });
        return rawResult;
      });

    task.promise = execPromise;
    return {
      accepted: true,
      busy: false,
      callId,
      promise: execPromise,
    };
  }

  cancelByCallId(callId, reason = 'Canli oturum tarafindan arac cagrisi iptal edildi.') {
    if (!this.activeTask || this.activeTask.callId !== callId) {
      return false;
    }
    this.activeTask.cancelled = true;
    this.toolExecutor?.cancelPendingConfirmations?.('autonomous_screen_task');
    this.toolExecutor?.autonomousAgent?.abort?.(reason);
    return true;
  }

  abortActive(reason = 'Kullanici tarafindan acil durduruldu') {
    if (this.activeTask) {
      this.activeTask.cancelled = true;
    }
    this.toolExecutor?.cancelPendingConfirmations?.('autonomous_screen_task');
    return this.toolExecutor?.autonomousAgent?.abort?.(reason) || false;
  }

  onSessionClosed(session = null) {
    if (this.activeTask && (!session || this.activeTask.session === session)) {
      this.activeTask.sessionClosed = true;
    }
  }
}

module.exports = {
  ComputerUseBroker,
  compactAutonomousResult,
};
