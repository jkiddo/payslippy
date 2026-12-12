// Machine-readable version of Intega's "Sådan læser du din lønseddel":
// https://www.integaone.dk/artikler/saadan-laeser-du-din-loenseddel

export const FIELD_GUIDE = {
  sources: [
    "https://www.integaone.dk/artikler/saadan-laeser-du-din-loenseddel",
    "https://www.danskindustri.dk/vi-radgiver-dig/personale/ferie-og-fridage/feriefridage/",
  ],
  specifikation_columns: {
    Specifikation:
      "line item: 4-digit code + description; correction rows also carry an F/T month tag (F0126 = repost at new amount, T0126 = reverse old amount, MMYY)",
    Grundlag: "the basis the amount is computed from (e.g. salary for pension/AM/tax)",
    Enheder:
      "units -- hours, km or days, depending on the line (e.g. ATP per worked hours, feriefri/ferie day counts)",
    Sats: "rate / percentage (e.g. 44.00 = 44% tax, 0.45 = 0.45% for St. Bededagskomp.)",
    beløb:
      "amount that flows through the month's net settlement (the rows' beløb sum to the NemKonto payout)",
    extra:
      "PARSER-ADDED: amounts matching no column -- informational / tax-basis figures that do NOT affect the net (company car/phone/health-insurance value, miljøtillæg, employer ATP, optjening rows, day counts)",
  },
  codes: {
    "1000":
      "Månedsløn -- agreed monthly salary for normal working time, incl. supplements and overtime",
    "1503": "bonus / aktieprogram (quarterly, extraordinary, new share scheme)",
    "3000": "Værdi af fri bil -- company car value (taxable benefit in kind)",
    "3004": "Miljøtillæg -- environmental allowance",
    "3050": "Værdi af fri telefon -- free phone value (benefit in kind)",
    "3061": "Værdi af sundhedsforsikring -- health insurance value (benefit in kind)",
    "3152": "Tandforsikring -- dental insurance deduction",
    "3800": "Feriefri saldo december -- feriefri balance carried over",
    "3810":
      "Feriefri MMDD -- feriefri days taken (day count; negative = reversal, often tagged with an earlier year)",
    "4605": "Ferietillæg -- holiday allowance paid out",
    "4911": "Ferie MMDD -- holiday days taken (day count)",
    "6021": "Pension egen obligatorisk -- mandatory employee pension (3%)",
    "6201": "Pension egen frivillig -- voluntary employee pension (13%)",
    "7500": "St. Bededagskomp. -- Great Bedding Day compensation accrued (optjening)",
    "7523": "St. Bededagskomp. Udbt. løb. -- compensation paid out with salary",
    "8100": "ATP A-sats -- employee ATP contribution (statutory, based on worked hours)",
    "8170": "ATP firmabidrag -- employer ATP contribution",
    "8220":
      "AM-bidrag af løn -- 8% labour market contribution on salary + overtime + forskudt tid, minus employee pension and ATP",
    "8250": "A-skat af løn -- withholding tax on A-indkomst",
    "8299":
      "Feriepenge opsparing -- holiday pay accrued (12.5% of the pay base); informational, it is not paid out with the salary",
    "8325":
      "AM-bidrag feriepenge -- AM-bidrag withheld from the accrued holiday pay (counted as tax withheld)",
    "8356":
      "A-skat feriepenge -- A-skat withheld from the accrued holiday pay (counted as tax withheld)",
    "8390":
      "Overførsel FerieKonto -- holiday pay left after tax, transferred to FerieKonto (units = holiday days earned)",
    "9420": "Frokostordning -- lunch scheme (post-tax deduction)",
    "9470": "Egenbetaling -- employee co-payment (e.g. for a company event)",
  },
  year_to_date: {
    "Pension egen": "pension contributions to the employee's scheme, year to date",
    "Indv ferieår DG": "holiday days AVAILABLE from the CURRENT holiday year after this pay period",
    "Tidl ferieår DG": "holiday days AVAILABLE carried over from PREVIOUS holiday year(s)",
    "Ferieberet.løn":
      "holiday-entitled salary + ferietillæg for the current holiday year (resets each September)",
    Feriefridage:
      "running BALANCE of feriefri days (a small day pool separate from the 25-day ferie): +0.42 days/month accrual, written down by 3810 rows, previous saldo carried in via 3800 rows; can go negative",
    Ferietillæg: "holiday allowance, year to date",
    "all other fields": "accumulate from 1 January through the current pay period",
  },
  holiday_rules: {
    holiday_year: "1 September - 31 August of the following year",
    accrual: "about 2.08 days per month (25 statutory days / 12)",
    behaviour: "days are written down when taken and disappear when used up",
    balance_note:
      "the payslip balance lags the time-registration system ('Saldoen på lønsedlen er forskudt i forhold til tidsregistrering'), so the real balance can differ",
  },
  feriefri_rules: {
    what: "paid days off ON TOP of the 5 statutory weeks of ferie (ferieloven). Agreement-covered employees normally have ~5 per ferieår/kalenderår (some seniority may be required); non-covered employees depend on company policy",
    payment:
      "on many agreements the value is paid to Fritvalgs Lønkontoen / Særlig Opsparing / a frihedskonto instead of salary on the day off; otherwise it is paid as salary (calculated like sick pay) and normally treated as ordinary salary (pension, feriegodtgørelse and fritvalgsbidrag on top)",
    unspent_days:
      "normally NOT carry-overable to the next period/year -- the employee instead has a claim to have their value paid out (kompensation); same on termination. Exact rules: the individual agreement or personnel policy",
    accrual_on_payslips:
      "+0.42 days per month, verified constant across all 11 months of 2026 (~5.04/year -- matches the typical ~5/year entitlement)",
    balance_behaviour:
      "'Feriefridage' YTD = running balance: previous saldo (3800 'Feriefri saldo december' row) + 0.42/month - 3810 'Feriefri MMDD' day counts; went negative in Feb 2026 (5 days taken in one week) and recovers via accrual",
    carryover_on_payslips:
      "despite the default no-carryover rule, these payslips carry the December saldo into January (3800 row) and the pool never resets -- the company scheme evidently keeps unspent days as a saldo",
    separation:
      "4911 'Ferie' rows draw down the ferieår DG balances; 3810 'Feriefri' rows draw down Feriefridage -- the two pools never mix",
    negative:
      "taking more than accrued drives the balance negative; how/when a negative balance is trued up is not visible on the payslip",
  },
  payouts: {
    "Overført til AP pension":
      "transfer to the occupational pension (matches the employee pension deductions)",
    "Overført via NemKonto": "net salary to the NemKonto account",
    "Overført til reg./konto":
      "net salary to a registered account (reported like NemKonto, payouts.payout_via = 'reg./konto')",
    "Overført til <pension provider>":
      "pension transfer (Danica, Pension Danmark, PFA, Nordea, ...); payouts.ap_pension + payouts.pension_provider",
    "disp. dato": "date the money is available on the account",
  },
} as const;
