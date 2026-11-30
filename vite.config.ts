import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function marketProxyPlugin(): Plugin {
  return {
    name: 'market-data-proxy',
    configureServer(server) {
      server.middlewares.use('/api/yahoo/chart', async (req, res) => {
        try {
          const url = new URL(req.url ?? '', 'http://localhost');
          const symbol = url.searchParams.get('symbol') || 'SPY';
          const interval = url.searchParams.get('interval') || '5m';
          const range = url.searchParams.get('range') || '1d';
          const target = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
            symbol
          )}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(
            range
          )}&includePrePost=true`;

          const upstream = await fetch(target, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
          });
          const text = await upstream.text();
          res.statusCode = upstream.status;
          res.setHeader('Content-Type', 'application/json');
          res.end(text);
        } catch (err: any) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err?.message ?? 'Yahoo proxy error' }));
        }
      });

      server.middlewares.use('/api/nasdaq/options', async (req, res) => {
        try {
          const url = new URL(req.url ?? '', 'http://localhost');
          const symbol = (url.searchParams.get('symbol') || 'SPY').toUpperCase();
          const assetclass = url.searchParams.get('assetclass') || 'etf';
          const target = `https://api.nasdaq.com/api/quote/${encodeURIComponent(
            symbol
          )}/option-chain?assetclass=${encodeURIComponent(assetclass)}&limit=300&money=all`;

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
          res.end(text);
        } catch (err: any) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err?.message ?? 'Nasdaq proxy error' }));
        }
      });

      server.middlewares.use('/api/deribit/options', async (req, res) => {
        try {
          const url = new URL(req.url ?? '', 'http://localhost');
          const currency = (url.searchParams.get('currency') || 'BTC').toUpperCase();
          const target = `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${encodeURIComponent(
            currency
          )}&kind=option`;

          const upstream = await fetch(target);
          const text = await upstream.text();
          res.statusCode = upstream.status;
          res.setHeader('Content-Type', 'application/json');
          res.end(text);
        } catch (err: any) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err?.message ?? 'Deribit proxy error' }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), marketProxyPlugin()],
});
