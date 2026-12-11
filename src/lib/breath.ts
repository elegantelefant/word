// ABOUTME: Breath cadence follows local time, slowing from 22:00 until 04:00.
// ABOUTME: Shared by decorative wait marks in Word, Outlook and Teams.

export function breathDuration(now = new Date()): number {
  const hour = now.getHours();
  return hour >= 22 || hour < 4 ? 5000 : 4000;
}
