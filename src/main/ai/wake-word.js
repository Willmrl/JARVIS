const { EventEmitter } = require('events');
const { spawn } = require('child_process');

/**
 * Lightweight Windows System.Speech wake-word listener ("Jarvis", "Hey Jarvis").
 * Gracefully degrades to Hotkey-only mode if Windows lacks a Speech Recognition pack.
 */
class WakeWordListener extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.running = false;
    this.available = false;
  }

  start() {
    if (this.running) return;

    const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  Add-Type -AssemblyName System.Speech
  $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  if (-not $recognizers -or $recognizers.Count -eq 0) {
    Write-Output "UNAVAILABLE:NoSpeechRecognizer"
    exit 0
  }
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($recognizers[0])
  $choices = New-Object System.Speech.Recognition.Choices
  $choices.Add([string[]]@("Jarvis", "Hey Jarvis", "Okay Jarvis", "Alo Jarvis"))
  $gb = New-Object System.Speech.Recognition.GrammarBuilder($choices)
  $grammar = New-Object System.Speech.Recognition.Grammar($gb)
  $engine.LoadGrammar($grammar)
  $engine.SetInputToDefaultAudioDevice()
  Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -Action {
    $conf = $EventArgs.Result.Confidence
    $txt = $EventArgs.Result.Text
    if ($conf -ge 0.62) {
      Write-Host ("WAKE:" + $txt + ":" + [Math]::Round($conf, 2))
    }
  } | Out-Null
  $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
  Write-Output "READY"
  while ($true) { Start-Sleep -Milliseconds 500 }
} catch {
  Write-Output ("UNAVAILABLE:" + $_.Exception.Message)
}
`;

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    this.proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    this.running = true;

    let buffer = '';
    this.proc.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line === 'READY') {
          this.available = true;
          this.emit('status', { available: true, active: true });
        } else if (line.startsWith('UNAVAILABLE:')) {
          this.available = false;
          this.emit('status', {
            available: false,
            active: false,
            reason: line.slice('UNAVAILABLE:'.length),
          });
          this.stop();
        } else if (line.startsWith('WAKE:')) {
          const [, phrase, conf] = line.split(':');
          this.emit('wake', { phrase, confidence: Number(conf || 0.7) });
        }
      }
    });

    this.proc.on('exit', () => {
      this.running = false;
      this.proc = null;
    });
  }

  stop() {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {}
      this.proc = null;
    }
    this.running = false;
    this.emit('status', { available: this.available, active: false });
  }
}

module.exports = { WakeWordListener };
