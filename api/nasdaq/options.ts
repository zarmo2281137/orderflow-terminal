export default async function handler(req: any, res: any) {
  try {
    const symbol = (req.query.symbol || 'SPY').toUpperCase();
    const assetclass = req.query.assetclass || 'etf';
    const target = `https://api.nasdaq.com/api/quote/${encodeURIComponent(
      String(symbol)
    )}/option-chain?assetclass=${encodeURIComponent(String(assetclass))}&limit=300&money=all`;

    const upstream = await fetch(target, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://www.nasdaq.com/',
      },
    });
    const text = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(text);
  } catch (err: any) {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: err?.message ?? 'Nasdaq proxy error' }));
  }
}
