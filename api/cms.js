// Small server-side proxy for the CMS Provider Data Catalog.
//
// The CMS provider-data API does not send CORS headers, so the browser cannot
// call it directly. This function runs on the server, fetches the CMS data,
// and hands it back to the front-end from the same origin.

export default async function handler(req, res) {
  // Let the page read the response from this proxy.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const endpoint = req.query.endpoint;
  if (!endpoint || typeof endpoint !== "string") {
    res.status(400).json({ error: "Missing 'endpoint' query parameter." });
    return;
  }

  // Only proxy the CMS datastore query endpoints. That keeps this from being
  // used like an open relay.
  if (
    !/^provider-data\/api\/1\/datastore\/query\/[\w-]+\/\d+\?/.test(endpoint)
  ) {
    res.status(400).json({ error: "Endpoint not permitted." });
    return;
  }

  const target = "https://data.cms.gov/" + endpoint;

  try {
    const upstream = await fetch(target, {
      headers: { Accept: "application/json" },
    });
    const text = await upstream.text();
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    // Cache successful responses at the edge. CMS data changes slowly.
    if (upstream.ok)
      res.setHeader(
        "Cache-Control",
        "s-maxage=3600, stale-while-revalidate=86400",
      );
    res.status(upstream.status).send(text);
  } catch (err) {
    res
      .status(502)
      .json({ error: "Upstream CMS request failed.", detail: String(err) });
  }
}
