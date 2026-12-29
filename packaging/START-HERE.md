# Your first T3Rex project

## Install and open

Use a build you trust. Keep the files in this download together. Open a terminal in the folder containing this guide and run the following check.

```sh
bash install.sh --check
```

The check verifies the package checksum and shows the destination. On portable Linux builds it also reports missing libraries. When the check passes, install with `bash install.sh`.

- **Ubuntu 24.04 and Arch Linux** · With a matching native package, the installer uses apt or pacman to resolve the dependencies. Review the system prompt, then open **T3Rex Experimental** from your applications menu.
- **Portable Linux** · Launch `~/.local/opt/T3RexExperimental/t3rex-experimental`. Keep the folder intact. You need a compatible system with GTK 4.14+, WebKitGTK 6 and support for the WebKit sandbox. Prefer the native package where available.
- **Apple silicon** · Open T3Rex Experimental from Applications in your home folder. Experimental builds are ad hoc signed. If Gatekeeper blocks a downloaded build, [build locally](https://github.com/emiara-tech/t3rex#build-from-source).

## Start working

1. Choose **Set up T3Rex**. To start without an account, choose **Use shell only**. The app includes Node. Git is optional for a plain new folder.
2. To work with an agent, follow the guide to [install T3 Code](https://t3.codes/download) and connect to its local server. In **Provider settings**, enable and sign in to one provider. Return to the guide and select **Check again**, then pick a model.
3. Choose a project name and parent folder or open an existing directory. **Create & open** creates the directory, with Git if selected. Your first message is a draft.
4. Check the agent’s working folder and permissions. If prompted, use **Add folder to T3** to register the project. **Send** starts the conversation.

Use **Commands → Work together** for handoffs and optional window sharing. To troubleshoot, open **Commands → Set up T3Rex** or run `t3rex doctor` in a T3Rex shell.
