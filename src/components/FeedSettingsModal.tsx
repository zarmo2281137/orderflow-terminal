import React, { useState } from 'react';
import { X } from 'lucide-react';

interface FeedSettingsModalProps {
  polygonKey: string;
  onSave: (polygonKey: string) => void;
  onClose: () => void;
}

export const FeedSettingsModal: React.FC<FeedSettingsModalProps> = ({
  polygonKey,
  onSave,
  onClose,
}) => {
  const [keyInput, setKeyInput] = useState(polygonKey);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>DATA FEED &amp; API SETTINGS</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="feed-info-box">
            <strong>Поточні джерела без ключів:</strong>
            <ul>
              <li>
                <b>Binance 24/7 (PAXGUSDT, BTCUSDT, ETHUSDT)</b> — реальний L2 стакан, живі тіки
                <code>aggTrade</code> і футпринт без вихідних.
              </li>
              <li>
                <b>Yahoo Finance (SPY, QQQ, ES=F, NQ=F, GC=F)</b> — реальні бари OHLCV; у
                вихідні показує останню сесію (<code>MARKET CLOSED</code>).
              </li>
              <li>
                <b>Nasdaq / Deribit</b> — реальні опціонні OI для розрахунку <b>GEX</b>.
              </li>
            </ul>
          </div>

          <label className="field-label">
            Polygon.io API Key (опціонально — для живого US WebSocket потоку у будні):
            <input
              type="password"
              className="field-input"
              placeholder="Вставте ваш Polygon.io API Key..."
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
            />
          </label>
          <p className="field-hint">
            Для справжнього L2 стакана CME/Nasdaq (ES, NQ, SPY) у промислових терміналах (ATAS /
            Quantower) використовують платні фіди <b>Databento</b>, <b>Rithmic</b> або{' '}
            <b>Polygon.io / Alpaca</b>. Ключ зберігається локально у вашому браузері.
          </p>
        </div>

        <div className="modal-footer">
          <button type="button" className="tb-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="tb-btn active"
            onClick={() => {
              onSave(keyInput.trim());
              onClose();
            }}
          >
            Save &amp; Reconnect
          </button>
        </div>
      </div>
    </div>
  );
};
