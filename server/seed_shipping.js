"use strict";

const { db, tx } = require("./db");
const shipping = require("./shipping");

/**
 * Delivery zones and postage bands.
 *
 * The Nairobi zones and their fees are the client's own live courier pricing,
 * carried over unchanged — this is the same business, so inventing a new fee
 * table would put the new site out of step with what they actually charge.
 *
 * Postage bands are new. Fees are per order rather than per card: the marginal
 * cost of a second card in the same envelope is nil, and charging twice for it
 * is the kind of thing that loses the second card from the basket.
 */

const ZONES = [
  ["PICKUP",      "Agent pickup / Mtaani drop-off",     "Collect from your preferred agent or Mtaani shop.", 220,  10],
  ["SUPER_METRO", "Satellite towns via Super Metro",    "Thika, Kikuyu, Ruiru, Juja, Ngong, Kitengela.",      250,  20],
  ["B",           "Upper Hill / Hurlingham / Ngara",    "Upperhill, Valley Road, Community, Hurlingham, Nairobi Hospital, Pangani, Ngara, KNH, Ojijo Road.", 300, 30],
  ["C",           "Westlands / Kilimani / Riverside",   "Riverside, Westlands, ABC, Kilimani, Kileleshwa, Westgate, General Mathenge, Parklands, MP Shah, Aga Khan, Oshwal.", 350, 40],
  ["E",           "South B / Lang'ata / Imara",         "South B and C, Mbagathi, Madaraka, Nairobi West, Lang'ata, Carnivore, Bellevue, NextGen Mall, Panari, Imara.", 350, 50],
  ["J",           "Thika Road north",                   "Roasters, Mountain Mall, Garden City, TRM, Lumumba Drive, USIU, Ngumba.", 350, 60],
  ["D",           "Kangemi / Loresho / Spring Valley",  "Kangemi, Loresho, Mountain View, Spring Valley, Lower Kabete, Industrial Area.", 400, 70],
  ["F",           "Lavington / Junction / Dagoretti",   "Junction Mall, Lavington, Kibra, Dagoretti Corner, Kawangware.", 400, 80],
  ["K",           "Outside Nairobi courier",            "Tell us your town and preferred courier in the notes.", 400, 90],
  ["N",           "Donholm / Buruburu / Pipeline",      "Donholm, Buruburu, Pipeline, Embakasi, Umoja, Kayole.", 400, 100],
  ["G",           "Ruaka / Runda / Gigiri",             "Ruaka, Runda, Gigiri, Two Rivers, Village Market, Rosslyn.", 450, 110],
  ["M",           "Kahawa / Zimmerman / Githurai",      "Kahawa Sukari, Kahawa West, Zimmerman, Githurai, Kasarani.", 450, 120],
  ["H",           "Syokimau / Gateway / Ruiru bypass",  "Syokimau, Gateway Mall, Ruiru bypass, Eastern bypass.", 600, 130],
  ["O",           "Utawala / Karen / Ruiru town",       "Utawala, Karen, Hardy, Ruiru town.", 650, 140],
  ["P",           "Rongai / Kikuyu / Kiambu town",      "Ongata Rongai, Kikuyu, Kiambu town, Wangige.", 800, 150],
  ["R",           "Athi River / Mlolongo / Kitengela",  "Athi River, Mlolongo, Kitengela, Machakos junction.", 900, 160],
  ["Q",           "Thika / Kamulu / outer east",        "Thika town, Kamulu, Joska, Malaa.", 1350, 170],
  ["S",           "Uganda / Tanzania courier",          "Cross-border courier. We confirm timing before dispatch.", 1100, 180],
];

/**
 * `countries` is a JSON array, or "*" for the catch-all. Exactly one band must
 * be the catch-all: a destination we have not listed still has to cost
 * something, or the basket ships for free by accident.
 */
const BANDS = [
  {
    code: "KE", label: "Kenya", days: "2-4 working days", fee: 250, sort: 10,
    countries: ["KE"],
  },
  {
    code: "EAC", label: "East Africa", days: "5-10 working days", fee: 650, sort: 20,
    countries: ["UG", "TZ", "RW", "BI", "SS", "ET", "SO"],
  },
  {
    code: "EU_UK", label: "UK and Europe", days: "7-14 working days", fee: 1200, sort: 30,
    countries: [
      "GB", "IE", "FR", "DE", "ES", "IT", "NL", "BE", "PT", "AT", "SE", "DK",
      "FI", "NO", "PL", "CZ", "GR", "HU", "RO", "CH", "LU", "SK", "SI", "HR",
      "BG", "EE", "LV", "LT", "CY", "MT", "IS",
    ],
  },
  {
    code: "NA", label: "United States and Canada", days: "7-14 working days", fee: 1400, sort: 40,
    countries: ["US", "CA"],
  },
  {
    code: "OC", label: "Australia and New Zealand", days: "10-18 working days", fee: 1600, sort: 50,
    countries: ["AU", "NZ"],
  },
  {
    code: "WORLD", label: "Rest of the world", days: "10-21 working days", fee: 1800, sort: 60,
    countries: "*",
  },
];

function seedShipping() {
  const zone = db.prepare(`
    INSERT INTO delivery_zones (code, label, description, fee_minor, sort_order, active)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(code) DO UPDATE SET label = excluded.label,
                                    description = excluded.description,
                                    fee_minor = excluded.fee_minor,
                                    sort_order = excluded.sort_order,
                                    active = 1`);

  const band = db.prepare(`
    INSERT INTO postage_bands (code, label, countries, fee_minor, days_label, sort_order, active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(code) DO UPDATE SET label = excluded.label,
                                    countries = excluded.countries,
                                    fee_minor = excluded.fee_minor,
                                    days_label = excluded.days_label,
                                    sort_order = excluded.sort_order,
                                    active = 1`);

  tx(() => {
    for (const [code, label, description, fee, sort] of ZONES) {
      zone.run(code, label, description, fee, sort);
    }
    for (const b of BANDS) {
      const countries = b.countries === "*" ? "*" : JSON.stringify(b.countries);
      band.run(b.code, b.label, countries, b.fee, b.days, b.sort);
    }
  });

  const catchAll = db.prepare(
    "SELECT COUNT(*) AS n FROM postage_bands WHERE countries = '*' AND active = 1"
  ).get().n;
  if (catchAll !== 1) {
    throw new Error(`postage needs exactly one catch-all band, found ${catchAll}`);
  }

  const rates = shipping.deriveRates();
  return { zones: ZONES.length, bands: BANDS.length, rates };
}

module.exports = { seedShipping };

if (require.main === module) {
  const out = seedShipping();
  console.log(`[seed] ${out.zones} zones, ${out.bands} postage bands, ${out.rates} currency rates`);
}
