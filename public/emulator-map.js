const emulatorBySystem = {
  'Famicom (FC)': 'mesen',
  'Nintendo Entertainment System (FC)': 'mesen',
  'Game Boy (GB)': 'mgba',
  'Game Boy Color (GBC)': 'mgba',
  'Game Boy Advance (GBA)': 'mgba',
  'Neo Geo Pocket Color (NGPC)': 'mednafen',
  'Sega Game Gear (GG)': 'mednafen',
  'Sega Master System (SMS)': 'mednafen',
  'TurboGrafx-16 (PCE)': 'mednafen',
  'Sega Genesis (MD)': 'blastem',
  'Super Famicom (SFC)': 'bsnes',
  'Super Nintendo Entertainment System (SFC)': 'bsnes',
  'Pico-8 (P8)': 'pico8 -run'
};

const emulatorByExtension = {
  nes: 'mesen',
  gb: 'mgba',
  gbc: 'mgba',
  gba: 'mgba',
  ngp: 'mednafen',
  gg: 'mednafen',
  sms: 'mednafen',
  pce: 'mednafen',
  md: 'blastem',
  sfc: 'bsnes',
  snes: 'bsnes',
  p8: 'pico8 -run'
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { emulatorBySystem, emulatorByExtension };
}
