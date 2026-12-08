# Hydrop Deepo

Hydrop Deepo is a web app for a single-branch water refilling station. It brings refill and merchandise sales, inventory management, an activity calendar, and an Owner dashboard for sales and stock reports into one place. The app uses React and TypeScript with Vite, an Express API, and PostgreSQL.

## Run on your own computer

Share the repository link. Each person runs the web app and API on their own computer and starts with a fresh PGlite database. Their accounts, sales, and inventory are saved in their own `server/.data/pglite` directory. Keep your database directory, `.env` files, and credentials private.

Install Git and Node.js 22.9.0 or newer with npm. For this setup, leave `DATABASE_URL` unset so the app creates its local database automatically. You can complete the setup without a Supabase account or API key.

1. Clone the repository and install dependencies.

   ```sh
   git clone https://github.com/jasterdmndl/Hydrop-Deepo.git
   cd Hydrop-Deepo
   npm ci
   ```

2. Create the local database directory and an Owner account before starting the server.

   ```sh
   mkdir server/.data
   npm run provision "--" --username owner --role OWNER
   ```

   The terminal prints your temporary password once. Keep it private for step 5.

3. From the repository root, start the API in one terminal and leave it running.

   ```sh
   npm run dev:server
   ```

4. From the same directory in a second terminal, start the web app.

   ```sh
   npm run dev:web
   ```

   *(Optional)* To enable the **Explore 3D Showcase** button (`/showcase/`) locally, run `npm run build:landing` once from the repository root.

5. Open [http://localhost:5173](http://localhost:5173) on that computer. The web app connects to its local API on port `3000`. Sign in as `owner` with the temporary password and choose your own password. Save the one-time recovery code privately, then select **I saved my recovery code** to open the modules.

On later visits, repeat steps 3 and 4 and sign in with your chosen password. Your saved records stay in the same local database.
