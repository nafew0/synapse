---
name: formats
description: "Prepare a document in one of the user's institution's own approved formats: letters, office orders, notices, meeting minutes, requisition, claim and application forms. Use whenever the institution_format tool lists a format that fits the request, before the docx, xlsx or official-correspondence skills."
user-invocable: false
---

# Institution formats

The user's institution uploaded its own formats and an admin approved each one. You fill one with
values; the scripts build the file in the institution's exact layout. You never draw the layout,
write cell addresses or edit the original yourself.

> Scripts are in `/mnt/data/skills/formats/scripts/`. Put `content.json` and other working files
> in `/mnt/data/qa/`; only the finished file goes at the top of `/mnt/data`.

## Steps

1. **Pick the format.** The formats are listed in your instructions with each one's "used for"
   text. Choose by that text, not the name alone. If two or more could fit the request (a purchase
   requisition and a travel requisition for "requisition"), ask the user once which one, naming
   them; do not guess.
2. **Get it.** Call `institution_format` with `action: "get"` and the format id. It copies
   `<slug>.format.json`, the original and any logo into `/mnt/data` and lists the fields. Call it in
   the same turn as the build: the copy is made for this turn only.
3. **Collect the values**, field by field, in the order of the field's sources:

   | Source | Where |
   |---|---|
   | `profile` | the user's name and email, given in the `get` result |
   | `memory` | what you already know about the user from memory (designation, department, phone) |
   | `kb` | `institution_kb` search: budget-line codes, names and titles of signatories, addresses |
   | `web` | web search, public facts only (a venue's address, an event's name, a typical price). Mark prices as estimates and give the source in your reply, not in the form: a form's cells hold the item's name only |
   | `user` | the request and earlier messages |

   - Fields marked **always a placeholder** (reference, memo and requisition numbers) are never
     written, even when the user gives one: the file shows a highlighted placeholder for the user to
     type in. Say so in your reply.
   - Fields marked **never guess** (amounts actually spent or claimed, approvals) are only ever
     filled from the user's own words. Otherwise leave them out.
   - Fields marked **computed** (amounts in words, totals, today's date, Bangla calendar dates) are
     worked out by the script. Never write them.
   - If a **required** field has no value from any source, ask the user for all such fields in
     one question before building. Optional fields left empty become placeholders.
4. **Write `content.json`**: an object of field name → value, with only the values you found.
   - `person` fields: `{"name", "designation", "department", "organisation", "phone"}`.
   - `list` fields: a list of strings; an item numbered as a range is `{"no": "2-12", "text": "…"}`.
   - Excel forms with a table: `"items": [ {column field: value, …}, … ]`, one object per row.
   - Dates as `YYYY-MM-DD`; the script writes them in the form's own style.
   - Write the values in the format's language. In a Bangla format everything is in Bangla script,
     even when the user wrote in English: names (মোঃ রফিকুল ইসলাম, not Md. Rafiqul Islam), posts,
     offices and terms (আইসিটি বিভাগ, একান্ত সচিব) and numbers in Bangla digits. Keep English only
     for what has no Bangla form, such as a web or email address.
5. **Build**, one command:

   ```bash
   cd /mnt/data/skills/formats/scripts
   python3 fill_xlsx.py /mnt/data/<slug>.format.json /mnt/data/qa/content.json "/mnt/data/<File name>.xlsx"   # Excel forms
   python3 fill_docx.py /mnt/data/<slug>.format.json /mnt/data/qa/content.json "/mnt/data/<File name>.docx"  # Word files
   python3 build_docx.py /mnt/data/<slug>.format.json /mnt/data/qa/content.json "/mnt/data/<File name>.docx" # Word layouts
   ```

   The `get` result names the one to run. A Word file is the institution's own file with only the
   named spots changed; give a body as paragraphs separated by a blank line.

   The script prints a report: `placeholders`, `missing_required`, for tables `table_total`, and
   for Word files `not_found` (spots of the format that were not in the file: tell the user).
   Name the file after the document and its subject, such as `Requisition - Monitors.xlsx`.
6. **Reply** in the user's language with the file and three short lists, leaving out empty ones:
   - **From memory:** fields you filled from what you remembered about the user.
   - **Estimated from the web:** each value and its source.
   - **Still to fill in:** every placeholder in the report, highlighted in yellow in the file.

Do not open, render or re-check the file after a clean build: the script already placed every
value. Rebuild only if the report shows a field you did have a value for as a placeholder.
