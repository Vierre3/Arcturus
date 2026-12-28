/** The time as the setting "Time format" asks, for the empty page and its preview. */
export function clockTime(format, date = new Date()) {
  const { DateTimeFormat } = Services.intl;
  if (format)
    return new DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hourCycle: format === 1 ? "h12" : "h23",
    }).format(date);
  // As the computer shows it, whatever language the browser is in.
  const { regionalPrefsLocales } = Cc[
    "@mozilla.org/intl/ospreferences;1"
  ].getService(Ci.mozIOSPreferences);
  return new DateTimeFormat(regionalPrefsLocales, {
    timeStyle: "short",
  }).format(date);
}
