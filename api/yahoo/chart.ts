export default async function handler(req: any, res: any) {
  try {
    const symbol = req.query.symbol || 'SPY';
    const interval = req.query.interval || '5m';
    const range = req.query.range || '5d';
    const target = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      String(symbol)
    )}?interval=${encodeURIComponent(String(interval))}&range=${encodeURIComponent(
      String(range)
    )}&includePrePost=true`;

    const upstream = await fetch(target, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    });
    const text = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(text);
  } catch (err: any) {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: err?.message ?? 'Yahoo proxy error' }));
  }
}
