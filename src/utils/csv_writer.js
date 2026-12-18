/**
 * CSV writer utility for financial data export
 */

const fs = require('fs').promises;
const path = require('path');
const createCsvWriter = require('csv-writer').createObjectCsvWriter;

class CSVWriter {
  constructor(baseDataPath) {
    this.baseDataPath = baseDataPath;
  }

  async ensureDirectoryExists(dirPath) {
    try {
      await fs.access(dirPath);
    } catch {
      await fs.mkdir(dirPath, { recursive: true });
    }
  }

  /**
   * Build the output filename.
   *
   * The trailing source tag marks what kind of data the file holds, so a CFD
   * series is never mistaken for exchange data with real volume:
   *   _cfd  Dukascopy CFD series (timestamp,open,high,low,close,volume)
   *   _cex  centralised crypto exchange data via CCXT
   *   _eobi exchange order-book data (Databento) - written elsewhere
   *
   * The tag is appended at the END on purpose: downstream code extracts the
   * symbol with filename.split('_')[0] (and [1] for crypto pairs), so a
   * trailing segment leaves that parsing untouched.
   */
  generateFilename(instrument, timeframe, dateRange, sourceTag = null) {
    const fromDate = dateRange.from.toISOString().split('T')[0];
    const toDate = dateRange.to.toISOString().split('T')[0];
    const tag = sourceTag ? `_${sourceTag}` : '';
    return `${instrument}_${timeframe}_${fromDate}_to_${toDate}${tag}.csv`;
  }

  async writeTradFiData(data, instrument, timeframe, dateRange) {
    const filename = this.generateFilename(instrument, timeframe, dateRange, 'cfd');
    const filePath = path.join(this.baseDataPath, filename);
    
    // Ensure directory exists
    await this.ensureDirectoryExists(path.dirname(filePath));

    // Define CSV headers for TradFi data
    const csvWriter = createCsvWriter({
      path: filePath,
      header: [
        { id: 'timestamp', title: 'timestamp' },
        { id: 'open', title: 'open' },
        { id: 'high', title: 'high' },
        { id: 'low', title: 'low' },
        { id: 'close', title: 'close' },
        { id: 'volume', title: 'volume' }
      ]
    });

    // Transform + write in chunks so we never hold a second full copy of millions of rows
    const toCsvRecord = record => {
      let timestamp, open, high, low, close, volume;
      
      // Handle both object format and array format from dukascopy-node
      if (Array.isArray(record)) {
        // Array format: [timestamp, open, high, low, close, volume]
        [timestamp, open, high, low, close, volume] = record;
      } else if (typeof record === 'object' && record !== null) {
        // Object format: {timestamp, open, high, low, close, volume}
        timestamp = record.timestamp;
        open = record.open;
        high = record.high;
        low = record.low;
        close = record.close;
        volume = record.volume;
      } else {
        // Invalid record format
        console.warn('Warning: Invalid record format, skipping:', record);
        return null;
      }
      
      // Handle timestamp conversion
      let formattedTimestamp;
      try {
        if (typeof timestamp === 'number') {
          // Unix timestamp in milliseconds
          const date = new Date(timestamp);
          formattedTimestamp = date.toISOString().split('T')[0] + ' ' + 
                              date.toISOString().split('T')[1].split('.')[0];
        } else if (typeof timestamp === 'string') {
          // String timestamp - try to parse and reformat
          const date = new Date(timestamp);
          if (!isNaN(date.getTime())) {
            formattedTimestamp = date.toISOString().split('T')[0] + ' ' + 
                               date.toISOString().split('T')[1].split('.')[0];
          } else {
            formattedTimestamp = timestamp; // Use as-is if can't parse
          }
        } else {
          // Fallback
          formattedTimestamp = new Date().toISOString().split('T')[0] + ' ' + 
                              new Date().toISOString().split('T')[1].split('.')[0];
        }
      } catch (error) {
        console.warn(`Warning: Invalid timestamp for record: ${error.message}`);
        formattedTimestamp = new Date().toISOString().split('T')[0] + ' ' + 
                            new Date().toISOString().split('T')[1].split('.')[0];
      }

      return {
        timestamp: formattedTimestamp,
        open: open || 0,
        high: high || 0,
        low: low || 0,
        close: close || 0,
        volume: volume || 0
      };
    };

    await this.writeInChunks(csvWriter, data, toCsvRecord);
    return filePath;
  }

  async writeCryptoData(data, symbol, timeframe, dateRange) {
    // Normalize symbol for filename: ETH/USDT -> ETH_USDT
    // Database expects format: BTC_USDT_m1_2025-08-20_to_2025-08-22_cex.csv
    const normalizedSymbol = symbol.replace('/', '_');
    const filename = this.generateFilename(normalizedSymbol, timeframe, dateRange, 'cex');
    const filePath = path.join(this.baseDataPath, filename);

    // Ensure directory exists
    await this.ensureDirectoryExists(path.dirname(filePath));

    // Define CSV headers for crypto data (similar structure)
    const csvWriter = createCsvWriter({
      path: filePath,
      header: [
        { id: 'timestamp', title: 'timestamp' },
        { id: 'open', title: 'open' },
        { id: 'high', title: 'high' },
        { id: 'low', title: 'low' },
        { id: 'close', title: 'close' },
        { id: 'volume', title: 'volume' }
      ]
    });

    // Transform CCXT candle format [timestamp, open, high, low, close, volume] to CSV format
    const isValidRecord = record => {
        // Handle both CCXT array format and object format
        const timestamp = Array.isArray(record) ? record[0] : record.timestamp;

        if (timestamp === undefined || timestamp === null) {
          console.warn(`⚠️  Skipping record with invalid timestamp: ${timestamp}`);
          return false;
        }

        const date = new Date(timestamp);
        if (isNaN(date.getTime())) {
          console.warn(`⚠️  Skipping record with invalid timestamp: ${timestamp}`);
          return false;
        }
        return true;
    };

    const toCsvRecord = record => {
        if (!isValidRecord(record)) return null;
        // Handle both CCXT array format [timestamp, open, high, low, close, volume] and object format
        if (Array.isArray(record)) {
          return {
            timestamp: new Date(record[0]).toISOString(),
            open: record[1],
            high: record[2],
            low: record[3],
            close: record[4],
            volume: record[5] || 0
          };
        } else {
          return {
            timestamp: new Date(record.timestamp).toISOString(),
            open: record.open,
            high: record.high,
            low: record.low,
            close: record.close,
            volume: record.volume || 0
          };
        }
    };

    await this.writeInChunks(csvWriter, data, toCsvRecord);
    return filePath;
  }

  /**
   * Map + write records in fixed-size chunks (csv-writer appends on each call after the first).
   * Keeps peak memory low for multi-million-row datasets.
   */
  async writeInChunks(csvWriter, data, mapFn, chunkSize = 100000) {
    if (data.length === 0) {
      await csvWriter.writeRecords([]);
      return;
    }
    for (let i = 0; i < data.length; i += chunkSize) {
      const chunk = [];
      const end = Math.min(i + chunkSize, data.length);
      for (let j = i; j < end; j++) {
        const rec = mapFn(data[j]);
        if (rec !== null) chunk.push(rec);
      }
      await csvWriter.writeRecords(chunk);
    }
  }

  async appendData(filePath, newData) {
    // For future use when we need to append data to existing files
    const csvWriter = createCsvWriter({
      path: filePath,
      header: [
        { id: 'timestamp', title: 'timestamp' },
        { id: 'open', title: 'open' },
        { id: 'high', title: 'high' },
        { id: 'low', title: 'low' },
        { id: 'close', title: 'close' },
        { id: 'volume', title: 'volume' }
      ],
      append: true
    });

    await csvWriter.writeRecords(newData);
  }
}

module.exports = CSVWriter;