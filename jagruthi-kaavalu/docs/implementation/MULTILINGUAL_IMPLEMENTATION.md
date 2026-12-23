# Multilingual implementation

- Library: next-intl (MIT), cookie-based locale (`jk_locale`), no URL prefixes. Dictionaries: `src/messages/en.json`, `kn.json`, `hi.json`.
- Language can be chosen on the welcome screen before login. After login it is stored per person in `profiles.locale` and restored on every login, so one family member's choice never changes another's.
- Push notifications are written in the recipient's language (`src/lib/i18n-server.ts`), not the sender's.
- Dates, times and numbers use `Intl` via next-intl with time zone Asia/Kolkata; storage is UTC.
- `tests/unit/i18n.test.ts` fails if any dictionary is missing a key, has an extra key, changes a `{placeholder}`, or has an empty string, and checks the 1906 helpline in every language.
- Playwright checks that the welcome, home and help pages do not scroll sideways on a 412 px phone in Kannada and Hindi.
- Technical identifiers (MQ-6, ADC, DHT22, Isolation Forest) stay in Latin script.

## Review required before real use

All Kannada and Hindi text was written for this prototype and has not been reviewed by fluent speakers. The emergency strings (`emergency.*`, `help.leakSteps`, `status.*`, `notify.*`) must be reviewed by fluent Kannada and Hindi speakers before any real deployment. Text-to-speech was not implemented because Kannada/Hindi voice availability could not be tested.

## Adding a string

Add the key to `en.json`, then `kn.json` and `hi.json`, then run `npm test`. Code uses `useTranslations()` (client) or `getTranslations()` (server); `t.has(key)` guards dynamic keys such as audit actions.
