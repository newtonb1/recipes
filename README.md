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
erase them after a week without a visit. Use **Save a backup file** regularly. It is in the menu (three dots) on the home page,
along with the other book tools.

- **Move to another device:** save a backup file, then use **Open a backup file** there.
- **Publish the book:** save a backup file, rename it `book.json`, and replace the one in the repository.
  New visitors start with those recipes. People who already use the site can press
  **Get recipes from the website**. Anyone who can open the site can read `book.json`.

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

## Organizing

Fill in **Kind** on a recipe (Desserts, Soups) and the home page gets a tab for it. A recipe with a photo
shows the photo on its card; the rest show their diagram.

## Printing

**Print** opens the browser's print window, set up for 8.5 x 11 paper. Choose "Save as PDF"
there to make a file. Recipes shrink to fit one page unless you turn that off.
**Print the whole book** adds a contents page and numbers every recipe.

## Files

| File | What it does |
|---|---|
| `tree.js` | The diagram: joining, moving and laying out steps |
| `store.js` | Saving in the browser, backup files |
| `app.js` | The screen, editing and printing |
| `style.css` | Look of the site and the printed page |
| `book.json` | Recipes a new visitor starts with |
| `fonts/` | Fira Sans, under the SIL Open Font License |
