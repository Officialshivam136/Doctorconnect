# Setting up the demo on Render, step by step

This puts a working copy of DoctorConnect (website, API and database) on [Render](https://render.com), using the free plan, so anyone can try it. It takes about **15 minutes of waiting and 5 minutes of clicking**. You do not need to install anything or edit any file.

> **What you get:** a **demo** with fictional sample data, five one-click sample accounts, simulated payments, and no real messages. It is for showing how the software works. It is **not** for real patients or real information.

## Before you start

- A **GitHub account** (you have one) and this repository (public): <https://github.com/Officialshivam136/Doctorconnect>
- An email address for a **Render account**. Signing up with your GitHub account is the easiest.
- Turn on **two-factor authentication** for both GitHub and Render (Account settings). A stolen login to either would let someone change or delete your deployment.

## Step 1: Create the Render account

1. Go to <https://dashboard.render.com/register> and choose **GitHub** to sign up.
2. If Render asks for payment details, that is usually identity verification for the free plan; the free resources below are not charged. Read what it says before you enter anything, and stop if it asks you to pick a paid plan.

## Step 2: Start the Blueprint

A *Blueprint* is a recipe file (`render.yaml`, already in the repository) that tells Render exactly what to create.

1. Open this link while signed in to Render:
   **<https://render.com/deploy?repo=https://github.com/Officialshivam136/Doctorconnect>**
2. Render asks you to connect GitHub if it has not been connected. Allow access to the **Doctorconnect** repository (it is enough to give access to just that one repository).
3. Give the Blueprint a name, for example `doctorconnect`.
4. Render shows what it will create. Check that you see exactly these three, all on the **Free** plan, region **Singapore**:

   | Name | Type |
   |---|---|
   | `doctorconnect-demo-db` | PostgreSQL database |
   | `doctorconnect-demo-api` | Web service (the API) |
   | `doctorconnect-demo` | Web service (the website) |

5. Press **Apply** (or **Deploy Blueprint**).

> **If Render says a name is already taken** (these names are shared across all Render users), cancel and change the names in `render.yaml` on GitHub, in all of these places, then try again: the two service `name:` lines, `APP_BASE_URL` and `CORS_ORIGINS` (the website's address) on the API, and `API_ORIGIN` (the API's address) on the website. An address is `https://<name>.onrender.com`. Ask me and I will make the change for you.

## Step 3: Wait for the build (10 to 20 minutes)

Render now builds two Docker images and starts the database. Open each service and look at **Events** and **Logs**.

- The **database** is ready first (status *Available*).
- The **API** builds, then starts. On its first start it creates all the database tables and fills in the sample data. In the log you will see lines like `demo data created` and `API listening`. This first start can take a couple of minutes.
- The **website** builds last.

You are done waiting when both services show **Live** in green.

## Step 4: Open it and try it

1. Open the website's address: **`https://doctorconnect-demo.onrender.com`** (use the address shown at the top of the `doctorconnect-demo` service if you changed the names).
2. A yellow banner says it is a demo. Click **Sign in**. Under **Try the demo**, press **Sign in as Patient**, **Doctor**, **Clinic administrator**, **Support agent** or **Platform admin**.
3. Things worth trying:
   - As **Patient**: find a doctor, book an appointment, read the visit summary under *Visit summaries*, leave a review, look at *Notifications*.
   - As **Doctor**: open a recent visit and write visit notes. Then sign in as the patient and see them.
   - As **Platform admin**: the operations screen, the doctor waiting for verification, review moderation, users.
   - As **Support agent**: the support queue.

> **The first page can take about a minute.** On the free plan Render puts a service to sleep after 15 minutes without visitors and wakes it on the next visit. If the first load shows an error, wait a minute and reload.

## Step 5: One check that matters (30 seconds)

The API protects itself by limiting how fast each visitor can try things. For that it has to know each visitor's real address, and that depends on how many Render servers sit in front of it.

1. Open `https://doctorconnect-demo.onrender.com/api/v1/meta`
2. Find the value of **`yourIp`**.
3. In another tab, search the web for **"what is my ip"**.
4. **They should match.**
   - **If they match:** done. (The Blueprint already sets `TRUST_PROXY_HOPS` to `6`, which was measured on Render: a visitor's request crosses six hops to reach the API.)
   - **If `yourIp` shows a different address (and it would be the same for everyone):** all visitors are being treated as one person, so after a handful of attempts everyone is told "too many attempts". Look at `forwardedFor`: it lists every address the request passed through, with the visitor's own address first. Count from the right to find your address; that count is the number to use. On the `doctorconnect-demo-api` service open **Environment**, change `TRUST_PROXY_HOPS`, save, and run **Manual Deploy**. Check `yourIp` again.
   - **Trade-off to know about:** with a large number, someone who calls the API address *directly* (not through the website) can put a made-up address first in `X-Forwarded-For` and be counted as that address. Per-account lockouts and one-time-code attempt limits still apply, and a demo sends no real messages, so this is acceptable here. A production setup should serve the website and API under one domain behind one ingress, and not leave the API reachable on its own.

## If something goes wrong

| What you see | What it means and what to do |
|---|---|
| The build fails (red) | Open the service, then **Logs**, and copy the last 40 lines to me. The Docker images were never built before this (Docker is not installed on my machine), so a first-build fix is likely and normal |
| The website loads, but "We could not load this" everywhere | The API is asleep or has not finished its first start. Wait two minutes and reload. If it persists, open the API service's Logs and send me what they say |
| "Too many attempts" for everyone | Step 5 above (`TRUST_PROXY_HOPS`) |
| Sign-in works but you are signed out after a moment | The website's address and `APP_BASE_URL` / `CORS_ORIGINS` on the API do not match. Make them identical, including `https://` |
| The sample doctors are missing | The sample data is created only when the database is empty. Check the API logs for `demo data created`; if there is an error instead, send it to me |
| Everything stopped working after about a month | Render deletes **free databases after 30 days**. Create a new free database (apply the Blueprint again); the sample data is recreated automatically |

## Putting out a new version

The repository is connected to Render by its public address only (no GitHub app), so **Render is not told when the code changes** and does not redeploy by itself. To deploy the latest code: open the `doctorconnect-demo-api` service (and `doctorconnect-demo` if the website changed), press **Manual Deploy**, then **Deploy latest commit**. To make it automatic, connect your GitHub account to Render (Account settings, GitHub) and re-link the services to the repository.

Changing a service's **environment variables** also needs a Manual Deploy before it takes effect.

## Running costs and housekeeping

- The free plan costs nothing. Free services sleep when idle, the free database has **no backups** and expires after 30 days, and free services share a monthly allowance of running hours.
- Visitors **share** the data. Someone's booking uses a time slot that the next person will not see.
- **Never enter real information** in the demo. The sample accounts and their password are public by design.
- To remove everything: Render dashboard, open each resource, **Settings**, **Delete**. Delete the database last.

## How I can help, and what I need from you

I cannot create your Render account or press the buttons in your Render dashboard, and **you should not paste Render passwords or API keys into this chat**. The safe way is:

1. You do Steps 1 and 2 (about 5 minutes).
2. You send me the two web addresses (and, if anything fails, the last lines of the log).
3. I check the deployment from outside (health, sign-in for every sample role, a real booking), fix whatever is wrong in the repository (Render redeploys automatically when the code on GitHub changes), and confirm it works.

A working copy of the same demo is already running on Vercel: <https://doctorconnect-demo.vercel.app>
