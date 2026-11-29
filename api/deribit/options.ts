export default async function handler(req: any, res: any) {
  try {
    const currency = (req.query.currency || 'BTC').toUpperCase();
    const target = `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${encodeURIComponent(
      String(currency)
    )}&kind=option`;

    const upstream = await fetch(target);
    const text = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(text);
  } catch (err: any) {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: err?.message ?? 'Deribit proxy error' }));
  }
}
