// Netlify Function adapter: Web Request in, Web Response out. All logic lives in lib/chat.js.
import { handleChat } from '../../lib/chat.js';

export default async (req, context) => {
  // Web Requests may omit the Host header (it's a "forbidden" header in the Fetch spec), so take the
  // host from the request URL, which is the public address the visitor actually used.
  const headers_ = Object.fromEntries(req.headers); // header names arrive lowercased
  headers_.host = new URL(req.url).host;
  const { status, headers, body } = await handleChat({
    method: req.method,
    headers: headers_,
    rawBody: req.method === 'POST' ? await req.text() : '',
    ip: context.ip, // set by Netlify from the real connection, so clients can't spoof it
  });
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
};

// Serve at /api/chat (the path the front end calls) instead of /.netlify/functions/chat.
export const config = { path: '/api/chat' };
