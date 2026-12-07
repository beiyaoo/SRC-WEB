 
export function deadlineTimestamp(value) {
  if (value === '' || value == null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return NaN;
  const timestamp = Date.parse(`${value}:00+08:00`);
  if (!Number.isFinite(timestamp)) return NaN;
   
  return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 16) === value ? timestamp : NaN;
}

export function registrationState(settings, now = Date.now()) {
  const deadline = deadlineTimestamp(settings.registrationDeadline);
  const start = deadlineTimestamp(settings.registrationStart);
  const upcoming = Number.isFinite(start) && now < start;
  const expired = Number.isFinite(deadline) && now >= deadline;
  const paused=settings.registrationControl==='paused';
  return { deadline, start, upcoming, expired:expired||settings.registrationControl==='closed', paused, open: settings.open && !paused && settings.registrationControl!=='closed' && !expired && !upcoming };
}

export function countdownParts(deadline, now) {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  return [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
}
