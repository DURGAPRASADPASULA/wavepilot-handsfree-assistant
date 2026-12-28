/**
 * WavePilot On-Device Agentic AI Planner & Executor
 * Turns natural spoken or typed goals (including multi-step requests like
 * "open YouTube and turn volume up" or "zoom in, take a shot, and remember it")
 * into ordered, executable action plans with live step-by-step status updates.
 */

function splitGoalClauses(input) {
  const cleaned = String(input || '')
    .trim()
    .replace(/[.!?]+$/g, '')
    .replace(/\b(please|can you|could you|would you|hey wavepilot|wavepilot|ok|okay)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];

  // Keep "remember X and Y" together when it starts with remember/note/remind
  if (/^(remember|note|save note|remind me|write down)\b/i.test(cleaned) && !/\b(then|also|after that)\b/i.test(cleaned)) {
    return [cleaned];
  }

  return cleaned
    .split(/\s*(?:\bthen\b|\band then\b|\bafter that\b|\band\b|\balso\b|,|;)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseSingleClause(clause) {
  const text = clause.trim();
  const lower = text.toLowerCase();

  // Notes / Reminders
  const noteMatch = text.match(/^(?:remember(?:\s+to|\s+that)?|remind\s+me(?:\s+to)?|save\s+(?:a\s+)?note(?:\s+that)?|add\s+(?:a\s+)?note(?:\s+that)?|note(?:\s+down)?|write\s+down)\s+(.+)$/i);
  if (noteMatch) {
    const content = noteMatch[1].trim();
    return { action: 'add_note', payload: content, label: `Save note: "${content}"`, icon: '✎' };
  }
  if (/\b(read|speak|tell)\b.*\bnotes?\b/i.test(lower)) {
    return { action: 'read_notes', label: 'Read saved notes', icon: '🔊' };
  }
  if (/\b(show|open|view|list)\b.*\bnotes?\b/i.test(lower)) {
    return { action: 'show_notes', label: 'Show notes', icon: '▤' };
  }

  // Screenshots vs Camera Photo Shots
  if (/\b(screenshot|screen\s*shot|capture\s+screen|grab\s+screen)\b/i.test(lower)) {
    return { action: 'take_screenshot', label: 'Take screenshot', icon: '▣' };
  }
  if (/\b(take\s+(?:a\s+)?(?:shot|photo|picture|pic|selfie)|snap(?:\s+a)?(?:\s+photo|\s+shot|\s+pic)?|click\s+(?:a\s+)?photo|capture\s+photo)\b/i.test(lower)) {
    return { action: 'take_photo', label: 'Take a photo shot', icon: '◉' };
  }

  // Zoom controls
  if (/\b(reset\s+zoom|normal\s+zoom|zoom\s+reset|zoom\s+100)\b/i.test(lower)) {
    return { action: 'zoom_reset', label: 'Reset zoom to 100%', icon: '◎' };
  }
  if (/\b(zoom\s+in|bigger|closer|enlarge|magnify)\b/i.test(lower)) {
    return { action: 'zoom_in', label: 'Zoom in', icon: '+' };
  }
  if (/\b(zoom\s+out|smaller|farther|shrink)\b/i.test(lower)) {
    return { action: 'zoom_out', label: 'Zoom out', icon: '−' };
  }

  // Volume controls
  if (/\b(volume\s+on|sound\s+on|audio\s+on|unmute|turn\s+on\s+(?:the\s+)?(?:volume|sound)|enable\s+sound)\b/i.test(lower)) {
    return { action: 'volume_on', label: 'Turn volume on', icon: '♪' };
  }
  if (/\b(mute|silence|volume\s+off|sound\s+off|turn\s+off\s+(?:the\s+)?sound|quiet\s+mode)\b/i.test(lower)) {
    return { action: 'volume_mute', label: 'Mute volume', icon: '✕' };
  }
  if (/\b(volume\s+up|louder|turn\s+(?:it\s+)?up|raise\s+(?:the\s+)?volume|increase\s+volume|higher\s+volume)\b/i.test(lower)) {
    return { action: 'volume_up', label: 'Increase volume', icon: '▲' };
  }
  if (/\b(volume\s+down|quieter|turn\s+(?:it\s+)?down|lower\s+(?:the\s+)?volume|decrease\s+volume|softer)\b/i.test(lower)) {
    return { action: 'volume_down', label: 'Decrease volume', icon: '▼' };
  }

  // Media
  if (/\b(play\s+music|start\s+music|play\s+audio|resume\s+music)\b/i.test(lower) || lower === 'play') {
    return { action: 'media_play', label: 'Play music', icon: '▶' };
  }
  if (/\b(pause\s+music|stop\s+music|stop\s+playing)\b/i.test(lower)) {
    return { action: 'media_pause', label: 'Pause music', icon: '⏸' };
  }

  // Phone call / message intents
  const callMatch = text.match(/^call\s+(.+)$/i);
  if (callMatch) {
    return { action: 'dial_phone', payload: callMatch[1].trim(), label: `Call ${callMatch[1].trim()}`, icon: '☎' };
  }

  // Open / Launch apps (dynamic)
  const openMatch = text.match(/^(?:open|launch|start|switch\s+to|go\s+to)\s+(.+)$/i);
  if (openMatch) {
    const target = openMatch[1].replace(/^the\s+/i, '').trim();
    if (/^(home|home\s*screen)$/i.test(target)) {
      return { action: 'global_home', label: 'Go to home screen', icon: '⌂' };
    }
    if (/^notes?$/i.test(target)) {
      return { action: 'show_notes', label: 'Open notes', icon: '▤' };
    }
    if (/^sensors?$/i.test(target)) {
      return { action: 'open_tab', payload: 'sensors', label: 'Open Sensors', icon: '◎' };
    }
    if (/^mappings?|actions?$/i.test(target)) {
      return { action: 'open_tab', payload: 'mappings', label: 'Open Mappings', icon: '⊞' };
    }
    if (/^offline|status$/i.test(target)) {
      return { action: 'open_tab', payload: 'offline', label: 'Open Offline Status', icon: '↓' };
    }
    return { action: 'open_app', payload: target, label: `Open ${target}`, icon: '↗' };
  }

  // Navigation & Gestures
  if (/\b(scroll\s+down|move\s+down|page\s+down|go\s+down)\b/i.test(lower)) {
    return { action: 'scroll_down', label: 'Scroll down', icon: '↓' };
  }
  if (/\b(scroll\s+up|move\s+up|page\s+up|go\s+up)\b/i.test(lower)) {
    return { action: 'scroll_up', label: 'Scroll up', icon: '↑' };
  }
  if (/\b(go\s+home|home\s+screen)\b/i.test(lower) || lower === 'home') {
    return { action: 'global_home', label: 'Go home', icon: '⌂' };
  }
  if (/\b(go\s+back|back|dismiss)\b/i.test(lower)) {
    return { action: 'dismiss_back', label: 'Go back', icon: '↩' };
  }
  if (/\b(next|skip|forward)\b/i.test(lower)) {
    return { action: 'next_item', label: 'Next item', icon: '→' };
  }
  if (/\b(previous|prev|last)\b/i.test(lower)) {
    return { action: 'prev_item', label: 'Previous item', icon: '←' };
  }
  if (/\b(approve|confirm|like|bookmark)\b/i.test(lower)) {
    return { action: 'approve', label: 'Approve item', icon: '✓' };
  }
  if (/\b(select|tap|click)\b/i.test(lower)) {
    return { action: 'select', label: 'Select', icon: '◉' };
  }
  if (/\b(read\s+aloud|speak\s+card|read\s+this|read\s+it)\b/i.test(lower)) {
    return { action: 'read_aloud', label: 'Read aloud', icon: '🔊' };
  }
  if (/\b(calibrate|center\s+head|reset\s+pose)\b/i.test(lower)) {
    return { action: 'calibrate', label: 'Calibrate head pose', icon: '◎' };
  }
  if (/\b(unlock|lock)\b/i.test(lower)) {
    return { action: 'lock_toggle', label: 'Toggle control lock', icon: '🔒' };
  }
  if (/\b(pause\s+all|stop\s+all|emergency\s+stop|sleep)\b/i.test(lower)) {
    return { action: 'pause_all', label: 'Pause all controls', icon: '⏸' };
  }
  if (/\b(resume|wake\s+up)\b/i.test(lower)) {
    return { action: 'resume_all', label: 'Resume controls', icon: '▶' };
  }
  if (/\b(go\s+offline|offline\s+mode)\b/i.test(lower)) {
    return { action: 'set_offline', payload: true, label: 'Switch to Offline mode', icon: '◐' };
  }
  if (/\b(go\s+online|online\s+mode)\b/i.test(lower)) {
    return { action: 'set_offline', payload: false, label: 'Switch to Online mode', icon: '●' };
  }
  if (/\b(demo\s+mode|practice\s+mode)\b/i.test(lower)) {
    return { action: 'start_demo', label: 'Start Demo Mode', icon: '◈' };
  }
  if (/\b(high\s+contrast)\b/i.test(lower)) {
    return { action: 'toggle_contrast', label: 'Toggle high contrast', icon: '◑' };
  }

  // Live info / assistant answers
  if (/\b(time|what\s+time)\b/i.test(lower)) {
    return { action: 'tell_time', label: 'Check current time', icon: '◔' };
  }
  if (/\b(date|what\s+day|today)\b/i.test(lower)) {
    return { action: 'tell_date', label: 'Check today’s date', icon: '◷' };
  }
  if (/\b(battery|charge|power\s+level)\b/i.test(lower)) {
    return { action: 'tell_battery', label: 'Check battery level', icon: '⚡' };
  }
  if (/\b(status|how\s+are\s+you|are\s+you\s+there|hi|hello|hey)\b/i.test(lower)) {
    return { action: 'greet_status', label: 'Assistant status', icon: '●' };
  }
  if (/\b(help|what\s+can\s+you\s+do|commands?)\b/i.test(lower)) {
    return { action: 'show_help', label: 'List capabilities', icon: '?' };
  }

  return null;
}

export function planGoal(rawInput) {
  const goal = String(rawInput || '').trim();
  const clauses = splitGoalClauses(goal);
  const steps = [];

  for (const clause of clauses) {
    const parsed = parseSingleClause(clause);
    if (parsed) {
      steps.push({ id: `step-${steps.length + 1}`, ...parsed, status: 'pending' });
    }
  }

  return {
    goal,
    steps,
    understood: steps.length > 0
  };
}

export async function executePlan(plan, executor, { onStepUpdate } = {}) {
  const results = [];
  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    step.status = 'running';
    if (onStepUpdate) onStepUpdate(step, i, plan.steps);

    try {
      const res = await executor(step);
      step.status = res?.ok === false ? 'error' : 'done';
      step.detail = res?.message || '';
      results.push({ step, ok: step.status === 'done', message: step.detail });
    } catch (err) {
      step.status = 'error';
      step.detail = err?.message || 'Action failed';
      results.push({ step, ok: false, message: step.detail });
    }

    if (onStepUpdate) onStepUpdate(step, i, plan.steps);
    if (i < plan.steps.length - 1) {
      await new Promise((r) => setTimeout(r, 220));
    }
  }
  return results;
}
