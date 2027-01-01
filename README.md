# Recipe Book

Recipes drawn as diagrams: ingredients down the left, and each step spans the ingredients it uses.
It is a plain website with nothing to install or build.

## Put it on GitHub Pages

1. Create a repository on GitHub and upload everything in this folder to it.
2. In the repository, open **Settings**, then **Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute or two the address appears at the top of that page.

To try it on your own computer, run `python3 -m http.server` in this folder and open
http://localhost:8000. Opening `index.html` directly works too, but without the starter recipe.

## Where recipes are kept

Recipes and photos are saved in the browser they were typed into. They are **not** sent to GitHub, and
they do not appear on other devices by themselves. Clearing browser data erases them, and Safari may
erase them after a week without a visit. Use **Save** regularly. It is in the menu (three dots) on the home page,
along with the other book tools.

**Save** downloads the book as a Word file that also carries the recipes themselves, photos and colors included.

- **After clearing the browser:** open the site, choose **Open a saved book**, and pick that Word file. The book comes
  back exactly as it was saved. Changes made to the file in Word are not read back.
- **Move to another device:** press **Save**, then use **Open a saved book** there.
- **Publish the book:** press **Save**, rename the file `book.docx`, and put it in the repository. It is used instead of `book.json`.
  New visitors start with those recipes. People who already use the site are
  offered any new ones once. Anyone who can open the site can read it.

## Making a diagram

1. Press **New recipe**, then type the first ingredient. You can paste a whole ingredient list at once.
2. Drag a step such as "mix" from the tray onto the diagram. Yellow rows show what it will cover.
   Drop it on an ingredient, on an empty space, or on the left or right side of another step to go before or after it.
3. The order you add steps in doesn't matter. Drag a step to move it, or pull the green bar on its top or bottom
   edge to cover more or fewer ingredients.
4. You can also click the tabs beside several ingredients and press **Join into a step**. They don't have to be next
   to each other. Drag a tab to move that row.

You can drop photos straight onto the page while editing.

## Cooking

When you are not editing, tap an ingredient or step to cross it off. Crossing off a step also crosses off
what went into it. Marks are only for the moment: they never print and are gone once the tab is closed.
Tap a photo to enlarge it.

## Importing a Word recipe book

In the menu (three dots) on the home page, press **Import a link or Word file**, then **Choose a Word file**. The document is read in the browser and split
into recipes, with their pictures. It works best when each recipe has a clear title (a heading, bold or larger
text) above its ingredients. Check each recipe afterwards. Older `.doc` files need saving as `.docx` first.
Don't add a private document to this repository, since everything in it is public.

## Adding a recipe from a link

In the menu (three dots) on the home page, press **Import a link or Word file** and paste a recipe's web address. Browsers don't let one site read
another, so the address is sent to a free page-reading service (allorigins.win, then r.jina.ai) that fetches it.
Some sites block this. Pasting the recipe's text into the same box always works and sends nothing anywhere.
Make-ahead, storage, substitution and similar tips found on the page go into the notes.
The diagram is a first draft. The original instructions stay under the page to check against, and are never printed.

## Organizing

Fill in **Kind** on a recipe (Desserts, Soups) and the home page gets a tab for it. A recipe with a photo
shows the photo on its card; the rest show their diagram.

## Printing

**Print** opens the browser's print window, set up for 8.5 x 11 paper. **Save as PDF** makes a file to share:
the whole book from the home page menu, or one recipe from the menu on its page. Recipes shrink to fit one page unless you turn that off.
To print only some, press **Select** on the home page, choose recipes, then **Print**.
**Print the whole book** adds a contents page and numbers every recipe.

## Files

| File | What it does |
|---|---|
| `tree.js` | The diagram: joining, moving and laying out steps |
| `store.js` | Saving in the browser, saved copies |
| `import.js` | Turning a link or pasted text into a recipe |
| `word.js` | Reading a Word document |
| `export.js` | Making PDF and Word files, and opening saved ones |
| `app.js` | The screen, editing and printing |
| `style.css` | Look of the site and the printed page |
| `book.json` | Recipes a new visitor starts with |
| `fonts/` | Fira Sans (`.woff2` for the screen, `.ttf` for PDF files), under the SIL Open Font License |
