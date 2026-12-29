//! The same checks for a person, a shell script and an agent. The renderer
//! can request a check, but cannot choose an executable or supply arguments.
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use t3rex_core::pty;

pub fn adapter() -> Result<Command> {
    let folder = env::current_exe()?
        .parent()
        .context("No helper folder")?
        .to_owned();
    // macOS reserves Contents/Helpers for signed executables.
    let script = if cfg!(target_os = "macos") && folder.ends_with("Contents/Helpers") {
        folder.join("../Resources/Studio/bridge.cjs")
    } else {
        folder.join("bridge.cjs")
    };
    ensure!(
        script.is_file(),
        "Missing T3 adapter. Rebuild or reinstall T3Rex."
    );
    let bundled = folder.join("node");
    let mut command = Command::new(if bundled.is_file() {
        bundled
    } else {
        PathBuf::from("node")
    });
    command
        .arg(script)
        .current_dir(folder)
        .env_remove("T3REX_OPEN")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stderr(Stdio::null());
    Ok(command)
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Check {
    Inspect,
    Connect,
    Start,
    Refresh,
}

fn find(name: &str) -> Option<PathBuf> {
    env::split_paths(&env::var_os("PATH")?)
        .filter(|p| p.is_absolute())
        .map(|dir| dir.join(name))
        .find(|path| pty::executable(path))
}

pub fn git() -> Option<PathBuf> {
    find("git")
}

fn check_server(check: Check, folder: Option<&Path>) -> Result<Value> {
    let mut command = adapter()?;
    command.arg("--setup").arg(match check {
        Check::Inspect => "inspect",
        Check::Connect => "connect",
        Check::Start => "start",
        Check::Refresh => "refresh",
    });
    if let Some(folder) = folder {
        command.arg(folder);
    }
    let out = command
        .output()
        .context("Install Node 22.18 or newer, or use a packaged build.")?;
    ensure!(
        out.status.success(),
        "The adapter could not run. Check Node or reinstall T3Rex."
    );
    serde_json::from_slice::<Value>(&out.stdout)
        .ok()
        .filter(Value::is_object)
        .context("The adapter returned an invalid setup report.")
}

pub fn report(check: Check, folder: Option<&Path>) -> Value {
    let mut result = check_server(check, folder)
        .unwrap_or_else(|e| json!({"state":"adapter", "message":e.to_string()}));
    if let Some(folder) = folder {
        result["folder"] = json!(folder.to_string_lossy());
    }
    result["git"] = json!(git());
    let shell = pty::shell();
    result["shell"] = json!(pty::executable(&shell).then_some(shell));
    result["commands"] = json!({
        "codex": find("codex").is_some(),
        "claude": find("claude").is_some(),
        "vibe": find("vibe").is_some(),
        "curl": find("curl").is_some(),
    });
    result["platform"] = json!(env::consts::OS);
    result
}

pub fn summary(report: &Value) -> String {
    let printable = |s: &str| s.chars().filter(|c| !c.is_control()).collect::<String>();
    let have = |key: &str| {
        if report[key].is_string() {
            "found"
        } else {
            "missing"
        }
    };
    let mut lines = vec![format!(
        "Shell {} · Git {} · Node {}",
        have("shell"),
        have("git"),
        report["node"].as_str().unwrap_or("unavailable")
    )];
    if let Some(folder) = report["folder"].as_str() {
        lines.push(format!("Folder  {}", printable(folder)));
    }
    if !report["git"].is_string() {
        lines.push("Install Git on the workspace host to initialize or open a repository.".into());
    }
    if let Some(message) = report["message"].as_str() {
        lines.push(message.to_owned());
    } else if !report["cli"].is_string() && report["override"] == true {
        lines.push("T3REX_CLI must point to the full path of an executable t3 command.".into());
    } else if !report["cli"].is_string() {
        lines.push(
            "T3 CLI missing. Install the t3 command or set T3REX_CLI to its absolute path.".into(),
        );
    } else {
        lines.push(
            match report["state"].as_str() {
                Some("connected") => "T3 Code connected with temporary read access.",
                Some("stopped") => "T3 CLI found. Start the local server in setup.",
                Some("invalid") => "Check the T3 runtime. A local loopback server is required.",
                _ => "T3 CLI found. Check the server and CLI version, then reconnect.",
            }
            .into(),
        );
    }
    if let Some(providers) = report["providers"].as_array() {
        if let Some(target) = report["checkout"].as_str() {
            if report["checkout"] != report["folder"] {
                lines.push(format!(
                    "Review the different T3 checkout before sending  {}",
                    printable(target)
                ));
            } else {
                lines.push("This folder is registered in T3.".into());
            }
        } else if report["registered"] == false {
            lines.push(
                "No matching T3 project. Review the folder in an agent pane to add it.".into(),
            );
        } else if report["folder"].is_string() {
            lines.push(
                "Could not verify this checkout. Check the folder and Git installation.".into(),
            );
        }
        let mut disabled = 0;
        for provider in providers {
            let name: String = provider["name"]
                .as_str()
                .unwrap_or("Provider")
                .chars()
                .filter(|c| !c.is_control())
                .take(80)
                .collect();
            let status = match provider["status"].as_str() {
                Some("ready") => "ready",
                Some("disabled") => {
                    disabled += 1;
                    continue;
                }
                Some("missing") => "install in T3 Code",
                Some("signin") => "sign in privately",
                Some("empty") => "no models yet",
                _ => "check provider settings",
            };
            lines.push(format!("{name} · {status}"));
        }
        if disabled > 0 {
            lines.push(format!(
                "Disabled providers in T3 Code settings · {disabled}"
            ));
        }
        if !providers.iter().any(|p| p["status"] == "ready") {
            lines.push("Enable and sign in to one provider in T3 Code settings.".into());
        }
    }
    lines.push("In T3Rex, open Commands → Set up T3Rex for help.".into());
    lines.join("\n")
}

pub fn doctor(mut args: impl Iterator<Item = String>) -> Result<()> {
    let option = args.next();
    ensure!(
        matches!(option.as_deref(), None | Some("--json")) && args.next().is_none(),
        "Use t3rex doctor [--json]."
    );
    let result = report(Check::Connect, Some(&env::current_dir()?));
    if option.is_some() {
        println!("{result}");
    } else {
        println!("{}", summary(&result));
    }
    Ok(())
}
