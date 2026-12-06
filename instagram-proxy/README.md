# Insta grab: setup

The page in [`docs/`](../docs) runs on GitHub Pages. Instagram does not let other
websites read its posts, so the page asks a small proxy (`worker.js`) that you run
on Cloudflare's free plan (100,000 requests a day). Setup takes about 10 minutes, once.

## 1. Put the proxy on Cloudflare

1. Sign up or log in at <https://dash.cloudflare.com> (free plan is enough).
2. Go to **Workers & Pages → Create → Create Worker** (the "Hello World" starter).
3. Name it `insta-grab-proxy` and click **Deploy**.
4. Click **Edit code**, delete everything in `worker.js`, paste the full contents of
   [`worker.js`](worker.js) from this folder, and click **Deploy**.
5. Copy the worker's address, e.g. `https://insta-grab-proxy.<your-name>.workers.dev`.
   Opening it in a browser should show `{"ok":true,...}`.

(Using the command line instead: `npx wrangler deploy` inside this folder.)

## 2. Only let your page use it

In the worker: **Settings → Variables and Secrets → Add**

| Type | Name | Value |
|---|---|---|
| Text | `ALLOWED_ORIGINS` | `https://pc-testing.github.io` |

Click **Deploy**. Other websites can then not use your proxy.

## 3. (Recommended) Add an Instagram login

Instagram often hides posts from servers, or shows them only the first picture of a
carousel. Giving the proxy an Instagram login fixes most of that.

**Use a spare Instagram account, not your main one.** Instagram may ask that
account to verify itself or log it out, because the requests come from Cloudflare.

1. On a computer, log in to the spare account at instagram.com.
2. Open the browser's developer tools (F12) → **Application** (Chrome) or
   **Storage** (Firefox) → **Cookies** → `https://www.instagram.com`.
3. Copy the value of `sessionid` and of `csrftoken`.
4. In the worker: **Settings → Variables and Secrets → Add**, type **Secret**:
   - `IG_SESSIONID` = the `sessionid` value
   - `IG_CSRFTOKEN` = the `csrftoken` value
5. Click **Deploy**. Don't log out of that account in the browser (that ends the
   session); just close the tab. If fetching stops working weeks later, repeat these
   steps with fresh values.

## 4. Turn on GitHub Pages

In the GitHub repo: **Settings → Pages → Build and deployment**:
Source **Deploy from a branch**, Branch **main**, folder **/docs** → **Save**.

After a minute the page is at <https://pc-testing.github.io/Claude-auto/>.

## 5. Tell the page where the proxy is

Either:

- edit [`docs/config.js`](../docs/config.js) and set
  `window.INSTA_PROXY_URL = 'https://insta-grab-proxy.<your-name>.workers.dev';`
  (works on all your devices), or
- open the page, expand **Settings**, paste the address, **Save**, then **Test**
  (saved in that browser only).

## Using it

Paste a post link and tap **Get images**. Then pick one:

- **Download all as ZIP**, or
- **Join into a grid**: always two rows on a white background.

| Images ticked | Grid |
|---|---|
| 1 | the image itself |
| 2 | one above the other |
| 3–4 | 2 × 2 (empty cell stays white) |
| 5–6 | 2 rows × 3 columns (empty cell stays white) |
| more | still 2 rows, one more column for every 2 images (big posts use smaller cells) |

If Instagram refuses a post, you can still add pictures from your device (or drop or
paste them onto the page) and make the grid from those.

## When it stops working

Instagram changes its site every few months. The usual fixes:

- **Only the first picture comes back, or "did not return this post":** do step 3,
  or repeat it with fresh cookie values.
- **It worked with a login and then stopped for every post:** Instagram has changed
  the ID of its post query. Update `POST_DOC_ID` near the top of `worker.js`. The
  current value is kept up to date by open-source tools such as
  [instaloader](https://github.com/instaloader/instaloader) (search its code for
  `doc_id_graphql_query`).
- Expand **What the proxy tried** under the error on the page to see which method
  failed and why.
