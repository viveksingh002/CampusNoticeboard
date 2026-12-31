# 📌 Campus Noticeboard

A web portal where college students can report lost or found items, claim them, chat with each other and arrange a safe handover. The interface is designed like a college cork noticeboard.

**Live demo:** https://campusnoticeboards.vercel.app

## Table of Contents

- [Features](#features)
- [How It Works](#how-it-works)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Development](#development)
- [Production Build](#production-build)
- [API Endpoints](#api-endpoints)
- [Known Limitations](#known-limitations)
- [Author](#author)

## Features

- Sign up with email OTP verification
- Login, logout and password reset by email
- Post lost or found items with a photo, category, date and place
- Automatic photo resizing before upload
- Search items and filter by type and status
- Claim an item, and accept or reject claims
- Chat between the poster and the accepted claimant
- Set a meeting place and mark the item as returned
- Personal activity page for posted and claimed items
- Edit and delete your own posts

## How It Works

1. **Post the item:** Add a lost or found item with a photo and the place.
2. **Claim it:** The other person sends a claim with proof, and the poster accepts it.
3. **Chat and meet:** Both agree on a meeting place in the chat.
4. **Hand it over:** Return the item and close the case.

| Status    | Meaning                         |
| --------- | ------------------------------- |
| Searching | The item is open for claims     |
| Matched   | A claim has been accepted       |
| Returned  | The item is back with its owner |

## Tech Stack

| Layer      | Technology                     |
| ---------- | ------------------------------ |
| Frontend   | React, React Router, Vite, CSS |
| Backend    | Node.js, Express               |
| Database   | MongoDB Atlas                  |
| Email      | Nodemailer with Gmail          |
| Deployment | Vercel                         |

## Project Structure

```
CampusNoticeboard/
├── client/                 # React source code
│   ├── src/
│   │   ├── components/     # Header, Toast
│   │   ├── pages/          # Home, Login, PostItem, ItemDetail, Activity
│   │   ├── api.js          # API requests
│   │   ├── utils.js        # Date and category helpers
│   │   ├── App.jsx         # Routes and layout
│   │   ├── main.jsx        # Entry point
│   │   └── index.css       # Styles
│   ├── index.html
│   └── vite.config.js
├── public/                 # Production build served by the backend
├── server.js               # Backend server and API
└── package.json
```

## Getting Started

### Requirements

- Node.js 22
- Git
- A MongoDB database
- A Gmail account with an App Password (for emails)

### Installation

```bash
git clone https://github.com/viveksingh002/CampusNoticeboard.git
cd CampusNoticeboard
npm install
```

Create a `.env` file in the main folder:

```
MONGODB_URI=your_mongodb_connection_string
GMAIL_USER=your_email@gmail.com
GMAIL_APP_PASSWORD=your_app_password
```

Then start the server:

```bash
npm start
```

Open http://localhost:3000

## Development

Run the backend and the frontend in two separate terminals.

**Terminal 1 (backend):**

```bash
npm start
```

**Terminal 2 (frontend):**

```bash
cd client
npm install
npm run dev
```

Open http://localhost:5173. Requests to `/api` are forwarded to the backend on port 3000.

Restart the backend after changing `server.js`.

## Production Build

```bash
cd client
npm run build
```

The build output is written to the `public` folder. This replaces its previous contents.

## API Endpoints

All endpoints start with `/api`.

| Method | Endpoint                | Purpose                |
| ------ | ----------------------- | ---------------------- |
| POST   | `/otp/send`           | Email a sign up OTP    |
| POST   | `/otp/verify`         | Verify OTP and sign up |
| POST   | `/login`              | Log in                 |
| POST   | `/logout`             | Log out                |
| POST   | `/forgot-password`    | Request a reset code   |
| POST   | `/reset-password`     | Set a new password     |
| GET    | `/me`                 | Current user           |
| GET    | `/stats`              | Item counts            |
| GET    | `/items`              | List and search items  |
| POST   | `/items`              | Post an item           |
| GET    | `/items/:id`          | Item details           |
| GET    | `/items/:id/image`    | Item photo             |
| PUT    | `/items/:id`          | Edit an item           |
| DELETE | `/items/:id`          | Delete an item         |
| POST   | `/items/:id/claims`   | Claim an item          |
| POST   | `/claims/:id/accept`  | Accept a claim         |
| POST   | `/claims/:id/reject`  | Reject a claim         |
| POST   | `/claims/:id/meeting` | Save the meeting place |
| POST   | `/items/:id/messages` | Send a chat message    |
| POST   | `/items/:id/returned` | Mark as returned       |
| GET    | `/my`                 | Your posts and claims  |

## Known Limitations

- This is a college project.
- Emails are sent from a single Gmail account, which has a daily sending limit.
- Without email settings, codes are shown on screen during local development only.
- Chat refreshes every 3 seconds instead of using a live connection.

## Author

[viveksingh002](https://github.com/viveksingh002)
