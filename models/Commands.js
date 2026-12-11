import ModelController from './ModelController.js';

export default class Commands extends ModelController {
    // id, label, icon, command, useTerminal, useShell, workDir, preferredTerminal, statusCommand, showInPanel
    constructor(settings) {
        super(settings, "commands");
    }
}