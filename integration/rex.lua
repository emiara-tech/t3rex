-- BEGIN t3rex agent sessions
do
  rex.action{
    name = "t3rex_agent", title = "Open Agent in T3Rex", category = "Agents",
    keywords = "t3 code agent session chat",
    run = function(ctx)
      if ctx.server or not ctx.block_id then error("Choose a local Rex terminal.", 0) end
      local proc = rex.block.call("com.superlogical.terminal", "process", {block_id = ctx.block_id})
      local cwd = proc and ((proc.foreground and proc.foreground.cwd) or (proc.child and proc.child.cwd))
      if not cwd then error("Cannot find the working directory of this pane.", 0) end
      local app = os.getenv("HOME") .. "/Applications/T3Rex.app"
      local result, err = rex.exec({"/usr/bin/open", "-a", app, cwd})
      if not result or not result.ok then error(err or (result and result.stderr) or "Could not open T3Rex", 0) end
      return {cwd=cwd}
    end,
  }
  rex.bind("ctrl+b>g", "t3rex_agent")
end
-- END t3rex agent sessions
