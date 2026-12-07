# iPhone Shortcuts

Each shortcut calls your API with **Get Contents of URL**. Replace `https://YOUR-API` with your
server URL (or `http://YOUR-MAC-IP:8000` on home Wi-Fi), and `YOUR_API_KEY` with your key.

> Your API key is saved inside these shortcuts. Don't share them.

In every **Get Contents of URL** action: tap **Show More** → add header `X-API-Key` = `YOUR_API_KEY`.

## Skip class
1. **Get Contents of URL**: `https://YOUR-API/classes/today` (Method: GET)
2. **Get Dictionary Value**: `classes` from *Contents of URL*
3. **Repeat with Each** item in *Dictionary Value*:
   - **Get Dictionary Value**: `code` from *Repeat Item*
4. **Choose from List**: *Repeat Results*, prompt "Which class?"
5. **Choose from Menu**, prompt "Why?", options: sick, tired, overslept, studying, work, other.
   In each option add a **Text** action with that word.
6. **Get Contents of URL**: `https://YOUR-API/classes/` + *Chosen Item* + `/skip`
   - Method: POST, Request Body: JSON, field `reason` = *Menu Result*
7. **Get Dictionary Value**: `skips_left` from *Contents of URL*
8. **Show Notification**: "Logged. Skips left: *Dictionary Value*"

Add it to your Home Screen (share icon → Add to Home Screen) or as a widget.

**Optional nudge:** Shortcuts → Automation → **Time of Day** (your class start time, weekdays) →
**Ask for Input / Choose from Menu** "Going to CS201?" → if **No**, call the skip URL.

## Log workout
1. **Choose from Menu** "Type": gym, run, walk, ride, other (a **Text** action in each).
2. **Ask for Input** (Number): "How many minutes?"
3. **Ask for Input** (Text, optional): "Notes?"
4. **Get Contents of URL**: `https://YOUR-API/workouts`
   - Method: POST, Request Body: JSON: `type` = *Menu Result*, `duration_min` = *Provided Input* (number),
     `notes` = the notes input
5. **Show Notification**: "Workout logged."

Strava activities sync on their own; this is for the gym and anything you don't record.

## Log a meal
1. **Choose from Menu** "Which meal?": breakfast, lunch, dinner, snack (a **Text** action in each).
2. **Ask for Input** (Text): "What did you eat?"
3. **Ask for Input** (Number, optional): "Calories?"
4. **Get Contents of URL**: `https://YOUR-API/meals`
   - Method: POST, Request Body: JSON: `kind` = *Menu Result*, `description` = the text, `calories` = the number

## Log an expense
1. **Ask for Input** (Number): "How much?"
2. **Choose from Menu** "Category": food, coffee, groceries, transport, school, fun, other (a **Text** action in each).
3. **Ask for Input** (Text, optional): "Note?"
4. **Get Contents of URL**: `https://YOUR-API/spending/expenses`
   - Method: POST, Request Body: JSON: `amount` = the number, `category` = *Menu Result*, `note` = the note
5. **Show Notification**: "Logged."

## My day
1. **Get Contents of URL**: `https://YOUR-API/today`
2. **Get Dictionary Value**: `summary`
3. **Show Result**

Pin it as a widget for a one-tap daily card, e.g. "4 commits · 2h music · gym 1h · skipped 1 of 3 classes".
