use std::io::{BufRead, BufReader, BufWriter, Write};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone)]
pub enum SidecarIncoming {
    Ready { config: Value },
    Response { id: u64, ok: bool, data: Value, error: Option<String> },
    Event { channel: String, payload: Value },
    HostCall { id: u64, action: String, payload: Value },
    Exited,
}

pub struct AiSidecar {
    child: Mutex<Option<Child>>,
    stdin: Arc<Mutex<Option<BufWriter<ChildStdin>>>>,
}

impl AiSidecar {
    pub fn spawn<F>(root_dir: &Path, is_smoke_test: bool, on_message: F) -> Result<Self, String>
    where
        F: Fn(SidecarIncoming) + Send + 'static,
    {
        let script = root_dir.join("src").join("main").join("ai-sidecar.js");
        if !script.exists() {
            return Err(format!("AI sidecar bulunamadi: {}", script.display()));
        }

        let mut cmd = Command::new("node");
        cmd.arg(&script);
        if is_smoke_test {
            cmd.arg("--smoke-test");
        }
        cmd.current_dir(root_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Node AI sidecar baslatilamadi: {}", e))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "AI sidecar stdin acilamadi.".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "AI sidecar stdout acilamadi.".to_string())?;

        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line_res in reader.lines() {
                let line = match line_res {
                    Ok(l) => l,
                    Err(_) => break,
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let val: Value = match serde_json::from_str(trimmed) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match kind {
                    "ready" => {
                        let config = val.get("config").cloned().unwrap_or(Value::Null);
                        on_message(SidecarIncoming::Ready { config });
                    }
                    "response" => {
                        let id = val.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                        let data = val.get("data").cloned().unwrap_or(Value::Null);
                        let error = val.get("error").and_then(|v| v.as_str()).map(|s| s.to_string());
                        on_message(SidecarIncoming::Response { id, ok, data, error });
                    }
                    "event" => {
                        let channel = val
                            .get("channel")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let payload = val.get("payload").cloned().unwrap_or(Value::Null);
                        if !channel.is_empty() {
                            on_message(SidecarIncoming::Event { channel, payload });
                        }
                    }
                    "host_call" => {
                        let id = val.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                        let action = val
                            .get("action")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let payload = val.get("payload").cloned().unwrap_or(Value::Null);
                        on_message(SidecarIncoming::HostCall { id, action, payload });
                    }
                    _ => {}
                }
            }
            on_message(SidecarIncoming::Exited);
        });

        Ok(Self {
            child: Mutex::new(Some(child)),
            stdin: Arc::new(Mutex::new(Some(BufWriter::new(stdin)))),
        })
    }

    fn send_json(&self, val: &Value) {
        if let Ok(mut guard) = self.stdin.lock() {
            if let Some(writer) = guard.as_mut() {
                if let Ok(line) = serde_json::to_string(val) {
                    let _ = writeln!(writer, "{}", line);
                    let _ = writer.flush();
                }
            }
        }
    }

    pub fn invoke(&self, id: Option<u64>, channel: &str, args: Value) {
        self.send_json(&json!({
            "type": "invoke",
            "id": id,
            "channel": channel,
            "args": args,
        }));
    }

    pub fn respond_host_call(&self, id: u64, ok: bool, data: Value, error: Option<String>) {
        self.send_json(&json!({
            "type": "host_response",
            "id": id,
            "ok": ok,
            "data": data,
            "error": error,
        }));
    }

    pub fn shutdown(&self) {
        self.invoke(None, "shutdown", Value::Null);
        if let Ok(mut guard) = self.stdin.lock() {
            *guard = None;
        }
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}

impl Drop for AiSidecar {
    fn drop(&mut self) {
        self.shutdown();
    }
}
