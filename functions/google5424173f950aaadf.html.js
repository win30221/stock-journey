// Pages redirects static .html URLs to extensionless paths. Serve the file directly for Google.
export function onRequest({ request, env }) {
  const asset = new URL('/google5424173f950aaadf', request.url);
  return env.ASSETS.fetch(new Request(asset, { method:request.method }));
}
