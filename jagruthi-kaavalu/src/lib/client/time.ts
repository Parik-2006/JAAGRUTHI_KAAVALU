/** A recorded (past) moment for relative display against a clock that ticks only every few seconds
 *  (next-intl useNow): an event newer than the last tick would otherwise read "in 5 seconds". */
export const pastAt = (iso: string | number | Date, now: Date) => new Date(Math.min(new Date(iso).getTime(), now.getTime()));
