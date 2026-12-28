# Bajet Tracker

Personal expense tracker (PWA) for laptop and Android. Data syncs through Supabase. Works offline.

## Features
- Add, edit and delete expenses: amount (RM), date, category, payment method, note.
- Salary cycle: salary comes on the 28th. On a weekend or public holiday, it comes on the last working day before.
- Home: total this cycle, days to salary, average per day, chart per category, last 10 entries.
- Expenses list per salary cycle or calendar month.
- Editable categories and Selangor/federal public holidays.
- Income: payslip PDF reader (fills all lines, checks nett pay), other income, private PDF storage.
- Year summary: gross, nett, EPF, SOCSO + SKBBK, EIS, PCB, Zakat, ASB and other income.
- Export to CSV (expenses and income).
- Offline entry: changes wait on the device and sync when the internet comes back.

## Setup
1. Supabase: create a project. Open **SQL Editor**, run `supabase.sql`, then run `supabase-income.sql`, then run `supabase-categories.sql`.
2. Supabase: open **Project Settings > API**. Copy the Project URL and the anon (publishable) key into `config.js`.
3. Supabase: open **Authentication > URL Configuration**. Set the Site URL to the GitHub Pages URL.
4. Open the app, click **Create account**, confirm the email, then sign in.
5. Optional: after your account exists, turn off **Allow new users to sign up** in **Authentication > Sign In / Providers**.

## Install
- Android (Chrome): open the URL, menu **⋮ > Add to Home screen / Install app**.
- Laptop (Chrome/Edge): click the install icon in the address bar.

## Files
- `index.html`, `styles.css`, `app.js`: the app.
- `cycle.js`: salary-cycle date logic.
- `payslip.js`: payslip PDF reader (pdf.js).
- `holidays.js`: default holidays, copied to the account on first sign-in.
- `sw.js`, `manifest.webmanifest`, `icons/`: PWA files.
- `supabase.sql`: database tables and security rules.
