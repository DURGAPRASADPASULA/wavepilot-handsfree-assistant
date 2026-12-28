/**
 * Central Action Dispatcher for WavePilot
 * Decouples gesture/head/voice detectors from the controlled UI state.
 */
import { AVAILABLE_ACTIONS } from '../config/defaults.js';

export function getActionLabel(actionId) {
  const found = AVAILABLE_ACTIONS.find((a) => a.id === actionId);
  return found ? found.label : actionId;
}

export function getActionIcon(actionId) {
  const found = AVAILABLE_ACTIONS.find((a) => a.id === actionId);
  return found ? found.icon : '•';
}

export function executeMappedAction(actionId, handlers) {
  if (!actionId || actionId === 'none') return false;
  const fn = handlers[actionId];
  if (typeof fn === 'function') {
    fn();
    return true;
  }
  return false;
}
