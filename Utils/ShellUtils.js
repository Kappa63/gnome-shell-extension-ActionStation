import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function expandDir(workDir) {
    return workDir?.startsWith("~") ? workDir.replace("~", GLib.get_home_dir()) : workDir;
}

function checkDir(dir) {
    if (dir && !Gio.File.new_for_path(dir).query_exists(null))
        throw new Error(`Working directory does not exist: ${dir}`);
}

export function needsTerminal(command, inTerminal) {
    return inTerminal || /^\s*sudo\s/.test(command ?? "");
}

export async function runCommand(command, inTerminal = false, workDir = "", preferredTerminal = "", useShell = false) {
    const expandedDir = expandDir(workDir);

    if (needsTerminal(command, inTerminal)) {
        return new Promise((resolve, reject) => {
            try {
                checkDir(expandedDir);
            } catch (e) {
                reject(e);
                return;
            }

            const cdCmd = expandedDir ? `cd ${GLib.shell_quote(expandedDir)} && ` : "";
            const wrappedCmd = `${cdCmd}${command}; echo; echo 'Process finished. Press any key to close...'; read -n 1;`;

            const terminals = [...new Set([preferredTerminal, 'xdg-terminal-exec', 'ptyxis', 'gnome-terminal', 'kgx'])];

            for (const term of terminals) {
                if (!term) continue;
                const binary = term.split(' ')[0];

                if (GLib.find_program_in_path(binary)) {
                    try {
                        let argv;
                        if (['gnome-terminal', 'ptyxis', 'kgx', 'xdg-terminal-exec'].includes(binary))
                            argv = [binary, '--', 'bash', '-c', wrappedCmd];
                        else
                            argv = [binary, '-e', 'bash', '-c', wrappedCmd];

                        let proc = new Gio.Subprocess({
                            argv: argv,
                            flags: Gio.SubprocessFlags.NONE
                        });
                        proc.init(null);

                        resolve({ inTerminal: true, output: "" });
                        return;
                    } catch (e) {
                        continue;
                    }
                }
            }

            reject(new Error("No valid terminal emulator found."));
        });
    }

    return new Promise((resolve, reject) => {
        try {
            checkDir(expandedDir);

            let argv;
            if (useShell) {
                argv = ['bash', '-c', command];
            } else {
                let [success, parsed] = GLib.shell_parse_argv(command);
                if (!success) throw new Error("Invalid command syntax");
                argv = parsed;
            }

            let launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            });
            if (expandedDir)
                launcher.set_cwd(expandedDir);

            let proc = launcher.spawnv(argv);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, stdout, stderr] = p.communicate_utf8_finish(res);
                    if (p.get_if_exited() && p.get_exit_status() !== 0) {
                        const err = stderr?.trim().slice(-300);
                        reject(new Error(err || `Exit code: ${p.get_exit_status()}`));
                    } else {
                        resolve({ inTerminal: false, output: stdout ?? "" });
                    }
                } catch (e) {
                    reject(e);
                }
            });
        } catch (e) {
            reject(e);
        }
    });
}

export function checkStatus(command, workDir = "", timeoutSeconds = 5, cancellable = null) {
    return new Promise(resolve => {
        let proc;
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
            });
            const expandedDir = expandDir(workDir);
            if (expandedDir && Gio.File.new_for_path(expandedDir).query_exists(null))
                launcher.set_cwd(expandedDir);
            proc = launcher.spawnv(['bash', '-c', command]);
        } catch (e) {
            resolve(false);
            return;
        }

        let timer = 0;
        const stop = () => {
            if (timer) {
                GLib.source_remove(timer);
                timer = 0;
            }
            proc.force_exit();
        };
        timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeoutSeconds, () => {
            timer = 0;
            proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        const cancelId = cancellable ? cancellable.connect(stop) : 0;

        proc.wait_async(null, (p, res) => {
            let ok = false;
            try {
                p.wait_finish(res);
                ok = p.get_if_exited() && p.get_exit_status() === 0;
            } catch (e) {
                ok = false;
            }
            if (timer) {
                GLib.source_remove(timer);
                timer = 0;
            }
            if (cancelId)
                cancellable.disconnect(cancelId);
            resolve(ok);
        });
    });
}
