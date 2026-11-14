# Mock data + date slider

Fixtures: **Apollo 11**, 2027-03-01 → 03-30, every 12 h (**59** aligned samples for ephemeris **and** bodies).

## How to use

```bash
npm run dev
```

1. **Home** — drag **Date / time**. Grey Moon moves; yellow Sun direction updates; panel az/el update.  
2. **Explore** — same slider (shared). Start, look around; Sun/Earth discs follow the date.  
3. Green = north (az 0°), red = east (az 90°).

## Regenerate

```bash
cd services/api
python tools_write_fixtures.py   # keeps bodies utc list = ephemeris samples
```
