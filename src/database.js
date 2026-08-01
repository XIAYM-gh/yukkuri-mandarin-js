export class Database {
  constructor() {
    this._data = new Map();
  }

  insertEntry(yinjie, tone, hiragana) {
    const key = `${yinjie}:${tone}`;
    this._data.set(key, { yinjie, tone, hiragana });
  }

  insertBatch(entries) {
    for (const [yinjie, tone, hiragana] of entries) {
      this.insertEntry(yinjie, tone, hiragana);
    }
  }

  queryByPinyin(yinjie, tone) {
    const key = `${yinjie}:${tone}`;
    const entry = this._data.get(key);
    return entry ? [[entry.yinjie, entry.tone, entry.hiragana]] : [];
  }

  queryByYinjie(yinjie) {
    const results = [];
    for (const [, entry] of this._data) {
      if (entry.yinjie === yinjie) {
        results.push([entry.yinjie, entry.tone, entry.hiragana]);
      }
    }
    return results;
  }

  queryBatch(entries, defaultVal) {
    return entries.map(([yinjie, tone]) => {
      const key = `${yinjie}:${tone}`;
      const entry = this._data.get(key);
      if (entry) return entry.hiragana;
      if (defaultVal === "keep") return yinjie;
      return defaultVal;
    });
  }

  queryAll() {
    const results = [];
    for (const [, entry] of this._data) {
      results.push([entry.yinjie, entry.tone, entry.hiragana]);
    }
    return results;
  }

  deleteByPinyin(yinjie, tone) {
    const key = `${yinjie}:${tone}`;
    this._data.delete(key);
  }

  deleteByYinjie(yinjie) {
    for (const [key, entry] of this._data) {
      if (entry.yinjie === yinjie) {
        this._data.delete(key);
      }
    }
  }

  close() {}
}
