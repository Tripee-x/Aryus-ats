# Ats client

The web client for Ats: React 19, Vite and Tailwind. It holds the public pages, the candidate portal, the staff portal and the company portal.

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # vitest
npm run lint
npm run build    # dist/
```

## Where the API is

`src/api/apiBase.js` is the only file that reads these variables. Import `API_BASE`, `API_ORIGIN`, `SOCKET_URL` or `SOCKET_PATH` from it.

| Variable | Meaning |
| --- | --- |
| `VITE_API_URL` | API origin. Unset means `http://localhost:5000`. `/` means the API is on the same origin as the page. |
| `VITE_SOCKET_URL` | Socket.IO origin, when it differs from the API. Unset follows `VITE_API_URL`. |
| `VITE_SOCKET_PATH` | Socket.IO path, when it is not `/socket.io`. Must match the server's `SOCKET_IO_PATH`. |
| `VITE_GOOGLE_CLIENT_ID` | Turns on Google sign-in. |

## Public demo

`src/hooks/useDemoConfig.js` reads `GET /api/demo/config` once per page load. When the server reports `demoMode: true`, the client shows the notice, the one-click sign-in blocks and the demo buttons, and hides the modules the server lists. Otherwise none of that renders.
