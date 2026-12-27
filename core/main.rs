mod media;
mod studio;
use anyhow::{Context, Result, bail};
use std::{env, path::Path};
use t3rex_core::{pty, store};

fn run() -> Result<()> {
    let mut args = env::args();
    let first = args.next().unwrap_or_default();
    if Path::new(&first)
        .file_name()
        .is_some_and(|name| name == "agent")
    {
        return store::agent(args);
    }
    match args.next().as_deref() {
        // Exact consumes its own host arguments before starting the application.
        // Both hosts support opening a project via the launch environment.
        Some("studio") => {
            let folder = args
                .next()
                .map(Into::into)
                .or_else(|| env::var_os("T3REX_OPEN"));
            studio::run(folder.as_deref().map(Path::new))
        }
        Some("agent") => store::agent(args),
        Some("broker") => {
            let id = args.next().context("Pane required.")?.parse()?;
            let cols = args.next().context("Columns required.")?.parse()?;
            let rows = args.next().context("Rows required.")?.parse()?;
            pty::serve(id, pty::Size { cols, rows })
        }
        _ => bail!("Use agent --help from a T3Rex shell."),
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("T3Rex: {error:#}");
        std::process::exit(1);
    }
}
