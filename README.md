# Action Station

[<img src="https://github.com/Kappa63/gnome-shell-extension-ActionStation/raw/master/assets/get-it-on-ego.png" height="100">](https://extensions.gnome.org/extension/9466/action-station)

**Action Station** is a productivity hub for GNOME Shell. It provides a unified menu to trigger API requests, mount remote file systems, and execute local shell commands directly from the top bar.

![screenshot](https://github.com/Kappa63/gnome-shell-extension-ActionStation/raw/master/assets/app-screenshot-v4.0.png)

---

## Key Features

* **Local Commands:** Execute shell scripts or system commands with optional terminal output, custom working directories, and full shell syntax (pipes, `&&`, variables).
* **Toggles:** Turn any command into an on/off switch using a status command (exit code 0 means on). Active toggles can show their own icon in the top bar.
* **API Integration:** Send GET/POST/PUT/PATCH/DELETE requests with custom headers, params, body data, and API key, Bearer, or Basic authentication. Responses are copied to the clipboard, either in full or just a single JSON field, and can be viewed in a dedicated popup.
* **Remote Mounts:** Mount SFTP or FTP servers into the file manager with a single click. SSH keys are picked up from your agent or `~/.ssh/config`.
* **Secure Secrets:** API keys, tokens, and passwords are stored in the GNOME Keyring, never in settings or exports.
* **Customizable Workflow:** Pick an icon for every action and for the top bar button, choose where the button sits, drag to reorder actions, and import or export your setup.

---

## Installation

### From Source

1.  **Clone the repository** into the local extensions directory:
    ```bash
    git clone https://github.com/Kappa63/gnome-shell-extension-ActionStation.git ~/.local/share/gnome-shell/extensions/action-station@kappa63.github.com
    ```

2.  **Compile the settings schema** (If not already done. It's required for the extension to recognize settings keys):
    ```bash
    glib-compile-schemas ~/.local/share/gnome-shell/extensions/action-station@kappa63.github.com/schemas/
    ```

3.  **Enable the extension**:
    ```bash
    gnome-extensions enable action-station@kappa63.github.com
    ```
    *Note: Users on Wayland may need to log out and back in for the extension to initialize.*

---

## Compatibility

Action Station is built for GNOME environments:
* **GNOME 48 / 49 / 50 / 51**

---

## Support and Contribution

To report bugs or suggest feature requests, please [open an issue](https://github.com/Kappa63/gnome-shell-extension-ActionStation/issues) on GitHub.

---

### License
This project is licensed under the [GPL-3.0 License](LICENSE).
