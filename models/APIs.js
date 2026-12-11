import ModelController from './ModelController.js';

export default class APIs extends ModelController {
    // id, label, icon, method, server, auth, headers, params, body, copyField, popup
    constructor(settings) {
        super(settings, "apis")
    }
}