// Reached only past the rate limit and the authorization guard: the 204 itself tells the client
// that its bearer passphrase is accepted, without any work behind it.
export function handleAccess(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
