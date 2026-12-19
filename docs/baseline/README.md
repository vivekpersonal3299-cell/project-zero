# Baseline time logging (start now, before go-live)

The pilot success measure (SRS §1, §19) compares **coordination and reporting time before vs during the pilot**. Without a baseline there is no result, so pilot team members should log a few comparable workdays now, on the current process.

**How:** each pilot team member fills one row per activity in `baseline_log_template.csv` (or a shared sheet with the same columns) for at least **5 comparable workdays**.

| Column | Meaning |
|---|---|
| date | YYYY-MM-DD |
| person_code | Anonymous code (e.g. ED-01), not a name |
| role | ops / lead / ideation / talent / producer / editor / designer / qc |
| brand_code | Brand the work was for |
| activity | `coordination` (follow-ups, chasing, status asks), `reporting` (EOD, client updates), `review` (QC/corrections), `planning` (task allocation) |
| minutes | Time spent |
| creatives_touched | How many creatives this was about |
| complexity | S / M / L / XL (see settings) |
| missed_deadline | yes / no |
| qc_first_pass | yes / no / n/a |
| notes | Optional, no personal data |

**Formula used later:** time saved % = (baseline minutes − pilot minutes) / baseline minutes × 100. Report the raw minutes and the sample size next to it.
