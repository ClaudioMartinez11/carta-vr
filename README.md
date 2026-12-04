# Carta VR

Digital restaurant menu with 360° dish views and true-to-size augmented reality.

## Features

### Customers
- Digital menu with search, suggestions and categories
- 3D dish viewer with augmented reality on supported phones
- Dish reviews (1–5 stars) with profanity and link filtering and rate limiting

### Restaurants
- Upload dish photos and mark the plate area
- Send replacement photos for published dishes
- Remove dishes and download the menu QR code

### Admin
- Review pending dishes and publish new 3D models
- Upload `.glb` models manually
- Remove dishes and download the menu QR code

## Tech stack

Node.js, Express, SQLite or PostgreSQL, Sharp, glTF Transform and S3-compatible client (`@aws-sdk/client-s3`).

## Getting started

Requires Node.js 22 or later.

```bash
npm install
npm start
```

Then open `http://localhost:3000/menu/<restaurant-slug>`.

With PostgreSQL, a `demo` restaurant is created automatically. With SQLite, add a restaurant to the database first.

## Pages

| Route | Description |
|---|---|
| `/menu/:slug` | Restaurant menu |
| `/item/:id` | Dish page |
| `/restaurant/:slug` | Restaurant panel |
| `/admin` | Admin panel |

## API

- `/api` – public menu and reviews
- `/api/restaurant` – restaurant panel (password protected)
- `/api/admin` – administration (password protected)

## Environment variables

Variables can be set in a `.env` file at the project root. Never commit this file.

| Variable | Description |
|---|---|
| `PORT` | Server port (default: 3000) |
| `PUBLIC_BASE_URL` | Public URL of the app, used in QR codes |
| `ADMIN_PASSWORD` | Required for the admin API |
| `RESTAURANT_PASSWORD` | Required for the restaurant API |
| `DB_PATH` | Custom SQLite file location |
| `DATABASE_URL` | PostgreSQL connection string |
| `REQUIRE_DATABASE_URL` | Set to `true` to require PostgreSQL |
| `DATA_DIR` | Folder for dish media (default: `data/`) |

## 3D generation

The model provider is chosen in this order:

1. `TRIPO_API_KEY` – Tripo
2. `WORKER_URL` – custom worker (`WORKER_MODE`: `plate` by default, `triposr` or `relief`)
3. `MESHY_API_KEY` – Meshy
4. None – a basic dish model is built locally

Models are saved as GLB and USDZ. Other services, such as outpainting, may need additional configuration.

## Storage

Dish media is saved on local disk by default. When S3 storage is configured, files are stored in a bucket. See `server/services/s3-client.js` for the settings.

## Scripts

| Command | Description |
|---|---|
| `npm start` / `npm run dev` | Start the server |
| `npm test` | Run tests |
| `npm run build` | Generate the menu QR code |
| `npm run optimize:menu-images` | Optimize menu images |

## Contributing

Suggestions and bug reports are welcome. Please open an issue.

## Author

Claudio Omar Suarez Martinez – Catamarca, Argentina
[GitHub](https://github.com/ClaudioMartinez11)
