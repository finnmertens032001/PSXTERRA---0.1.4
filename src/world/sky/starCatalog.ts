/**
 * Compact J2000 bright star catalog (~260 real named & major stars across BOTH
 * Northern and Southern hemispheres, accurately placing all major constellations
 * such as Ursa Major, Ursa Minor, Polaris, Cassiopeia, Orion, Scorpius, Cygnus,
 * Crux, Leo, Taurus, Pleiades, Gemini, Sagittarius, Lyra, Aquila, Pegasus,
 * Andromeda, Perseus, Auriga, Bootes, Virgo, Centaurus, Carina, Vela, Eridanus,
 * Piscis Austrinus, Canis Major/Minor, Draco, Cepheus, Hercules, Ophiuchus, etc.)
 * plus real J2000 naked-eye deep-sky objects (LMC, SMC, M31, M42, M45, Omega Cen, etc.).
 *
 * ZERO Three.js imports (unit-testable). Tuple format: [raDeg, decDeg, vMag, bv].
 */

export type CatalogStar = readonly [number, number, number, number];

export interface DeepSkyObject {
  id: string;
  raDeg: number;
  decDeg: number;
  /** Angular radius (major axis) in radians. */
  radiusRad: number;
  /** Elongation ratio (minor / major). */
  aspect: number;
  /** Position angle rotation in radians. */
  angleRad: number;
  /** Linear RGB tint. */
  color: readonly [number, number, number];
  /** Relative peak surface brightness (0..1). */
  intensity: number;
  /** 'galaxy' | 'nebula' | 'cluster' | 'dark' */
  kind: 'galaxy' | 'nebula' | 'cluster' | 'dark';
}

export const BRIGHT_STARS_J2000: readonly CatalogStar[] = [
  // --- Top ~45 brightest stars in the entire sky ---
  [101.29, -16.72, -1.46, 0.00], // Sirius (α CMa)
  [95.99, -52.70, -0.74, 0.15],  // Canopus (α Car)
  [219.90, -60.83, -0.27, 0.71], // Alpha Centauri
  [213.92, 19.18, -0.05, 1.23],  // Arcturus (α Boo)
  [279.23, 38.78, 0.03, 0.00],   // Vega (α Lyr)
  [79.17, 46.00, 0.08, 0.80],    // Capella (α Aur)
  [78.63, -8.20, 0.13, -0.03],   // Rigel (β Ori)
  [114.83, 5.22, 0.34, 0.42],    // Procyon (α CMi)
  [24.43, -57.24, 0.46, -0.16],  // Achernar (α Eri)
  [88.79, 7.41, 0.42, 1.85],     // Betelgeuse (α Ori)
  [210.96, -60.37, 0.61, -0.23], // Hadar (β Cen)
  [297.70, 8.87, 0.76, 0.22],    // Altair (α Aql)
  [186.65, -63.10, 0.76, -0.24], // Acrux (α Cru)
  [68.98, 16.51, 0.86, 1.54],    // Aldebaran (α Tau)
  [247.35, -26.43, 0.96, 1.83],  // Antares (α Sco)
  [201.30, -11.16, 0.97, -0.23], // Spica (α Vir)
  [116.33, 28.03, 1.14, 1.00],   // Pollux (β Gem)
  [344.41, -29.62, 1.16, 0.09],  // Fomalhaut (α PsA)
  [310.36, 45.28, 1.25, 0.09],   // Deneb (α Cyg)
  [191.93, -59.69, 1.25, -0.23], // Mimosa (β Cru)
  [152.09, 11.97, 1.36, -0.11],  // Regulus (α Leo)
  [104.66, -28.97, 1.50, -0.21], // Adhara (ε CMa)
  [113.65, 31.89, 1.58, 0.03],   // Castor (α Gem)
  [187.79, -57.11, 1.63, 1.59],  // Gacrux (γ Cru)
  [263.40, -37.10, 1.62, -0.22], // Shaula (λ Sco)
  [81.28, 6.35, 1.64, -0.22],    // Bellatrix (γ Ori)
  [81.57, 28.61, 1.65, -0.13],   // Elnath (β Tau)
  [138.30, -69.72, 1.68, 0.00],  // Miaplacidus (β Car)
  [84.05, -1.20, 1.69, -0.19],   // Alnilam (ε Ori)
  [332.06, -46.96, 1.74, -0.13], // Alnair (α Gru)
  [85.19, -1.94, 1.77, -0.21],   // Alnitak (ζ Ori)
  [165.93, 61.75, 1.79, 1.07],   // Dubhe (α UMa)
  [193.51, 55.96, 1.77, -0.02],  // Alioth (ε UMa)
  [51.08, 49.86, 1.79, 0.48],    // Mirfak (α Per)
  [107.10, -26.39, 1.83, 0.67],  // Wezen (δ CMa)
  [264.33, -43.00, 1.86, 0.41],  // Sargas (θ Sco)
  [276.04, -34.38, 1.85, -0.03], // Kaus Australis (ε Sgr)
  [125.63, -59.51, 1.86, 1.28],  // Avior (ε Car)
  [206.89, 49.31, 1.86, -0.19],  // Alkaid (η UMa)
  [89.88, 44.95, 1.90, 0.03],    // Menkalinan (β Aur)
  [252.17, -69.03, 1.91, 1.44],  // Atria (α TrA)
  [99.43, 16.40, 1.93, 0.00],    // Alhena (γ Gem)
  [306.41, -56.74, 1.94, -0.20], // Peacock (α Pav)
  [95.67, -17.96, 1.98, -0.23],  // Mirzam (β CMa)
  [141.90, -8.66, 1.98, 1.44],   // Alphard (α Hya)
  [37.95, 89.26, 1.98, 0.60],    // Polaris (α UMi)
  [31.79, 23.46, 2.00, 1.15],    // Hamal (α Ari)
  [10.90, -17.99, 2.04, 1.02],   // Diphda (β Cet)
  [283.82, -26.30, 2.05, -0.20], // Nunki (σ Sgr)

  // --- Ursa Major (Big Dipper) ---
  [165.46, 56.38, 2.37, -0.01],  // Merak
  [178.46, 53.69, 2.44, 0.00],   // Phecda
  [183.86, 57.03, 3.31, 0.08],   // Megrez
  [200.98, 54.93, 2.23, 0.02],   // Mizar
  [147.75, 59.04, 3.17, 0.34],   // υ UMa
  [134.80, 48.04, 3.14, 0.19],   // Talitha
  [167.42, 44.50, 3.01, 1.54],   // Tania Australis
  [155.58, 41.50, 3.45, 0.03],   // Tania Borealis
  [169.62, 33.09, 3.48, 0.59],   // Alula Borealis
  [142.88, 51.68, 3.67, 0.46],   // θ UMa

  // --- Ursa Minor (Little Dipper) ---
  [222.68, 74.16, 2.08, 1.47],   // Kochab
  [230.18, 71.83, 3.05, 0.05],   // Pherkad
  [236.01, 77.79, 4.29, 0.35],   // ζ UMi
  [244.38, 75.76, 4.95, 0.41],   // η UMi
  [251.49, 82.04, 4.21, 0.89],   // ε UMi
  [263.05, 86.59, 4.35, 0.02],   // δ UMi (Yildun)

  // --- Cassiopeia (W shape) ---
  [2.29, 59.15, 2.27, 0.34],     // Caph (β Cas)
  [10.13, 56.54, 2.23, 1.17],    // Schedar (α Cas)
  [14.18, 60.72, 2.47, -0.15],   // γ Cas
  [21.45, 60.24, 2.68, 0.13],    // Ruchbah (δ Cas)
  [28.60, 63.67, 3.38, -0.13],   // Segin (ε Cas)

  // --- Orion (Hourglass, Belt, Sword, Shield) ---
  [83.00, -0.30, 2.23, -0.22],   // Mintaka (δ Ori)
  [86.94, -9.67, 2.09, -0.18],   // Saiph (κ Ori)
  [83.78, 9.93, 3.39, -0.18],    // Meissa (λ Ori)
  [83.86, -5.91, 2.77, -0.24],   // Hatsya (ι Ori)
  [83.00, -7.02, 3.62, -0.18],   // υ Ori
  [74.64, 15.40, 3.19, 0.45],    // π3 Ori (Tabit)
  [73.72, 5.61, 3.69, -0.19],    // π4 Ori
  [72.80, 2.44, 3.72, -0.21],    // π5 Ori
  [74.09, 1.71, 4.07, -0.17],    // π2 Ori

  // --- Taurus (Hyades V + Pleiades M45 + Horns) ---
  [84.41, 21.14, 3.00, -0.18],   // Tianguan (ζ Tau)
  [67.15, 15.96, 3.40, 0.95],    // θ2 Tau
  [66.20, 15.63, 3.53, 0.98],    // ε Tau (Ain)
  [67.17, 17.54, 3.76, 1.01],    // δ1 Tau
  [64.95, 15.63, 3.65, 0.99],    // γ Tau
  [60.17, 12.49, 3.47, -0.12],   // λ Tau
  [56.87, 24.11, 2.87, -0.09],   // Alcyone (η Tau, M45)
  [57.29, 24.05, 3.63, -0.09],   // Atlas (M45)
  [56.22, 24.11, 3.70, -0.11],   // Electra (M45)
  [56.46, 24.37, 3.87, -0.07],   // Maia (M45)
  [56.58, 23.95, 4.18, -0.06],   // Merope (M45)
  [56.30, 24.47, 4.30, -0.11],   // Taygeta (M45)

  // --- Gemini ---
  [100.98, 25.13, 3.06, 1.40],   // Mebsuta (ε Gem)
  [106.03, 20.57, 3.79, 0.43],   // Mekbuda (ζ Gem)
  [110.03, 21.98, 3.53, 0.34],   // Wasat (δ Gem)
  [111.79, 27.80, 4.18, 0.32],   // ι Gem
  [115.63, 24.40, 3.57, 1.00],   // κ Gem
  [93.72, 22.51, 3.35, 1.60],    // Tejat (μ Gem)
  [95.74, 22.51, 3.53, 1.60],    // Propus (η Gem)

  // --- Leo ---
  [154.99, 19.84, 2.08, 1.15],   // Algieba (γ Leo)
  [177.26, 14.57, 2.14, 0.09],   // Denebola (β Leo)
  [168.53, 20.52, 2.56, 0.12],   // Zosma (δ Leo)
  [154.17, 23.42, 3.44, 0.31],   // Adhafera (ζ Leo)
  [168.56, 15.43, 3.33, 0.06],   // Chertan (θ Leo)
  [146.46, 23.77, 2.98, 0.80],   // Rasalas (ε Leo)
  [151.83, 16.76, 3.49, 0.00],   // η Leo
  [148.19, 26.01, 3.88, 1.22],   // μ Leo

  // --- Cygnus (Northern Cross) ---
  [305.56, 40.26, 2.23, 0.67],   // Sadr (γ Cyg)
  [311.55, 33.97, 2.46, 1.03],   // Gienah (ε Cyg)
  [296.24, 45.13, 2.87, -0.03],  // Fawaris (δ Cyg)
  [292.68, 27.96, 3.08, 1.13],   // Albireo (β Cyg)
  [318.23, 30.23, 3.21, 0.99],   // ζ Cyg
  [299.08, 35.08, 3.89, 0.95],   // η Cyg

  // --- Lyra & Aquila & Delphinus & Sagitta ---
  [282.52, 33.36, 3.52, -0.05],  // Sheliak (β Lyr)
  [284.74, 32.69, 3.24, -0.05],  // Sulafat (γ Lyr)
  [296.56, 10.61, 2.72, 1.52],   // Tarazed (γ Aql)
  [298.83, 6.41, 3.71, 0.86],    // Alshain (β Aql)
  [286.35, 13.86, 2.99, 0.10],   // ζ Aql
  [291.37, 3.11, 3.36, 0.32],    // δ Aql
  [287.44, -4.88, 3.43, 1.08],   // λ Aql
  [309.39, 15.91, 3.77, -0.05],  // Sualocin (α Del)
  [309.39, 14.60, 3.63, 0.44],   // Rotanev (β Del)
  [299.69, 19.49, 3.47, 1.57],   // γ Sge

  // --- Pegasus & Andromeda & Triangulum ---
  [346.19, 15.21, 2.49, -0.04],  // Markab (α Peg)
  [345.94, 28.08, 2.42, 1.67],   // Scheat (β Peg)
  [3.31, 15.18, 2.83, -0.23],    // Algenib (γ Peg)
  [326.05, 9.88, 2.39, 1.52],    // Enif (ε Peg)
  [340.37, 10.83, 3.41, 0.94],   // Homam (ζ Peg)
  [340.75, 30.22, 2.94, 0.84],   // Matar (η Peg)
  [2.10, 29.09, 2.06, -0.11],    // Alpheratz (α And)
  [17.43, 35.62, 2.06, 1.58],    // Mirach (β And)
  [30.97, 42.33, 2.10, 1.20],    // Almach (γ And)
  [9.83, 30.86, 3.27, 1.28],     // δ And
  [28.27, 29.58, 3.42, 0.14],    // Mothallah (α Tri)
  [32.39, 34.99, 3.00, 0.14],    // β Tri

  // --- Perseus & Auriga ---
  [47.04, 40.96, 2.12, -0.05],   // Algol (β Per)
  [58.53, 31.88, 2.85, -0.12],   // Atik (ζ Per)
  [55.73, 47.79, 3.01, -0.17],   // δ Per
  [59.46, 40.01, 2.89, -0.18],   // ε Per
  [45.20, 53.51, 2.93, 0.70],    // γ Per
  [75.49, 43.82, 2.99, 1.53],    // Almaaz (ε Aur)
  [89.93, 37.21, 2.62, -0.08],   // Mahasim (θ Aur)
  [74.25, 33.17, 2.69, 1.53],    // Hassaleh (ι Aur)

  // --- Bootes, Corona Borealis, Hercules, Draco, Cepheus ---
  [221.25, 27.07, 2.37, 0.97],   // Izar (ε Boo)
  [208.67, 18.40, 2.68, 0.58],   // Muphrid (η Boo)
  [218.02, 38.31, 3.03, 0.19],   // Seginus (γ Boo)
  [225.49, 40.39, 3.50, 0.95],   // Nekkar (β Boo)
  [217.96, 30.37, 3.58, 1.28],   // ρ Boo
  [233.67, 26.71, 2.23, -0.02],  // Alphecca (α CrB)
  [236.55, 26.29, 3.84, 0.00],   // γ CrB
  [247.56, 21.49, 2.77, 0.94],   // Kornephoros (β Her)
  [250.32, 31.60, 2.81, 0.65],   // ζ Her
  [258.66, 14.39, 3.09, 1.45],   // Rasalgethi (α Her)
  [255.07, 30.93, 3.92, -0.02],  // ε Her
  [259.21, 36.81, 3.16, 1.44],   // π Her
  [269.15, 51.49, 2.23, 1.52],   // Eltanin (γ Dra)
  [246.00, 61.51, 2.74, 0.91],   // Athebyne (η Dra)
  [262.61, 52.30, 2.79, 0.98],   // Rastaban (β Dra)
  [287.44, 67.66, 3.07, 1.00],   // Altais (δ Dra)
  [211.10, 64.38, 3.65, -0.05],  // Thuban (α Dra)
  [292.95, 73.36, 3.84, -0.08],  // ε Dra
  [319.64, 62.59, 2.44, 0.22],   // Alderamin (α Cep)
  [322.16, 70.56, 3.23, -0.22],  // Alfirk (β Cep)
  [354.84, 77.63, 3.21, 1.03],   // Errai (γ Cep)
  [332.71, 58.20, 3.35, 1.57],   // ζ Cep
  [311.32, 61.84, 3.43, 0.92],   // η Cep

  // --- Scorpius (J-hook) ---
  [240.08, -22.62, 2.32, -0.12], // Dschubba (δ Sco)
  [239.71, -26.11, 2.89, -0.19], // π Sco
  [241.36, -19.81, 2.62, -0.07], // Graffias (β Sco)
  [245.30, -25.59, 2.89, -0.13], // Alniyat (σ Sco)
  [248.97, -28.22, 2.82, 1.84],  // Paikauhale (τ Sco)
  [252.97, -34.29, 2.29, 1.15],  // Larawag (ε Sco)
  [253.08, -38.05, 3.04, -0.20], // μ1 Sco
  [254.42, -42.36, 3.62, -0.17], // ζ2 Sco
  [262.69, -42.99, 2.41, 1.07],  // Girtab (κ Sco)
  [265.62, -39.03, 2.69, -0.22], // Lesath (υ Sco)
  [265.43, -40.13, 3.21, -0.22], // ι1 Sco

  // --- Sagittarius (Teapot) ---
  [275.25, -29.83, 2.70, 1.38],  // Kaus Media (δ Sgr)
  [276.99, -25.42, 2.81, 1.04],  // Kaus Borealis (λ Sgr)
  [281.14, -27.00, 3.17, -0.11], // φ Sgr
  [285.65, -29.88, 2.60, 0.08],  // Ascella (ζ Sgr)
  [287.44, -21.02, 2.89, 0.35],  // Albaldah (π Sgr)
  [271.45, -30.42, 2.98, 1.00],  // Alnasl (γ Sgr)
  [274.41, -36.76, 3.11, -0.13], // η Sgr
  [286.74, -27.67, 3.32, 1.18],  // τ Sgr

  // --- Ophiuchus & Serpens ---
  [263.73, 12.56, 2.08, 0.15],   // Rasalhague (α Oph)
  [265.87, 4.57, 2.77, 1.16],    // Cebalrai (β Oph)
  [257.59, -15.72, 2.43, 0.06],  // Sabik (η Oph)
  [244.58, -3.69, 2.74, 1.58],   // Yed Prior (δ Oph)
  [245.77, -4.69, 3.24, 0.96],   // Yed Posterior (ε Oph)
  [250.25, -10.57, 2.56, 0.02],  // ζ Oph
  [260.50, -24.99, 3.27, 0.39],  // θ Oph
  [236.07, 6.43, 2.63, 1.17],    // Unukalhai (α Ser)

  // --- Virgo, Libra, Corvus, Hydra ---
  [190.42, -1.45, 2.74, 0.36],   // Porrima (γ Vir)
  [195.54, 10.96, 2.83, 0.94],   // Vindemiatrix (ε Vir)
  [203.67, -0.60, 3.38, 0.10],   // Heze (ζ Vir)
  [194.00, 3.40, 3.38, 1.58],    // Auva (δ Vir)
  [177.67, 1.76, 3.61, 0.55],    // Zavijava (β Vir)
  [222.72, -16.04, 2.75, 0.15],  // Zubenelgenubi (α Lib)
  [229.25, -9.38, 2.61, -0.11],  // Zubeneschamali (β Lib)
  [233.88, -14.79, 3.91, 0.95],  // γ Lib
  [183.95, -17.54, 2.59, -0.11], // Gienah (γ Crv)
  [188.60, -23.40, 2.65, 0.89],  // Kraz (β Crv)
  [187.47, -16.52, 2.95, 0.05],  // Algorab (δ Crv)
  [182.53, -22.62, 3.00, 1.33],  // Minkar (ε Crv)
  [129.41, 6.42, 3.38, 0.97],    // ε Hya
  [133.85, 5.95, 3.11, 0.00],    // ζ Hya
  [173.25, -31.86, 3.54, 0.92],  // ξ Hya

  // --- Southern Hemisphere Icons: Centaurus, Crux, Carina, Vela, Puppis, Eridanus, Piscis Austrinus ---
  [204.97, -53.47, 2.30, -0.22], // ε Cen
  [211.67, -36.37, 2.06, 1.01],  // Menkent (θ Cen)
  [199.74, -36.71, 2.75, 0.04],  // ι Cen
  [183.79, -58.75, 2.80, -0.10], // δ Cru (Imai)
  [182.10, -50.72, 2.58, -0.12], // δ Cen
  [140.53, -59.01, 2.25, 0.18],  // Aspidiske (ι Car)
  [160.74, -64.39, 2.76, -0.22], // θ Car
  [136.99, -43.43, 1.96, 1.66],  // Suhail (λ Vel)
  [122.38, -47.34, 1.78, -0.22], // Regor (γ Vel)
  [131.17, -54.71, 1.95, 0.04],  // Alsephina (δ Vel)
  [140.03, -55.01, 2.50, -0.18], // κ Vel (Markeb)
  [120.90, -40.00, 2.25, -0.26], // Naos (ζ Pup)
  [109.29, -37.10, 2.70, 1.62],  // π Pup
  [121.89, -24.30, 2.81, 0.43],  // ρ Pup (Tureis)
  [76.96, -5.09, 2.79, 0.13],    // Cursa (β Eri)
  [59.51, -13.51, 2.95, 1.59],   // Zaurak (γ Eri)
  [44.57, -40.30, 2.91, 0.13],   // Acamar (θ Eri)
  [6.57, -42.31, 2.39, 1.09],    // Ankaa (α Phe)
  [339.96, -46.88, 3.01, 0.08],  // β Gru
  [340.67, -51.32, 3.49, 0.04],  // ε Gru
  [334.63, -60.26, 2.85, 0.48],  // α Tuc
  [311.55, -66.20, 3.41, 0.99],  // β Pav
  [276.04, -45.97, 3.11, -0.17], // α Tel

  // --- Cetus, Aquarius, Capricornus, Pisces, Aries, Canis Major/Minor, Lepus ---
  [45.57, 4.09, 2.53, 1.64],     // Menkar (α Cet)
  [27.87, -10.33, 3.60, 0.89],   // ζ Cet
  [34.33, -3.18, 2.00, 1.43],    // Mira / o Cet (variable avg bright)
  [322.89, -5.57, 2.91, 0.83],   // Sadalsuud (β Aqr)
  [331.45, -0.32, 2.96, 0.98],   // Sadalmelik (α Aqr)
  [343.66, -15.82, 3.27, 0.05],  // Skat (δ Aqr)
  [304.51, -12.54, 3.57, 1.07],  // Giedi (α2 Cap)
  [305.25, -14.78, 3.08, 0.79],  // Dabih (β Cap)
  [326.76, -16.13, 2.87, 0.29],  // Deneb Algedi (δ Cap)
  [325.02, -16.66, 3.67, 0.32],  // Nashira (γ Cap)
  [30.51, 2.76, 3.82, 0.04],     // Alrescha (α Psc)
  [22.87, 15.35, 3.62, 0.97],    // η Psc
  [28.66, 20.81, 2.64, 0.13],    // Sheratan (β Ari)
  [28.38, 19.29, 3.88, -0.02],   // Mesarthim (γ Ari)
  [111.03, 8.29, 2.89, -0.09],   // Gomeisa (β CMi)
  [105.43, -23.83, 3.02, -0.08], // ο2 CMa
  [105.76, -27.93, 3.47, 1.65],  // σ CMa
  [111.02, -29.30, 2.45, -0.08], // Aludra (η CMa)
  [82.06, -20.76, 2.84, 0.82],   // Nihal (β Lep)
  [83.18, -17.82, 2.58, 0.21],   // Arneb (α Lep)
  [76.37, -22.37, 3.12, 1.38],   // ε Lep
  [86.74, -14.82, 3.55, 0.18],   // γ Lep
];

/** Real J2000 naked-eye deep-sky objects visible under Bortle Class 1 (0 light pollution). */
export const DEEP_SKY_OBJECTS_J2000: readonly DeepSkyObject[] = [
  // Large Magellanic Cloud (LMC) — iconic bright milky patch in Dorado/Mensa
  {
    id: 'lmc',
    raDeg: 80.89,
    decDeg: -69.76,
    radiusRad: 0.105,
    aspect: 0.82,
    angleRad: 0.4,
    color: [0.68, 0.76, 0.96],
    intensity: 0.42,
    kind: 'galaxy',
  },
  // Small Magellanic Cloud (SMC) — Tucana
  {
    id: 'smc',
    raDeg: 13.16,
    decDeg: -72.80,
    radiusRad: 0.056,
    aspect: 0.65,
    angleRad: -0.6,
    color: [0.64, 0.72, 0.92],
    intensity: 0.30,
    kind: 'galaxy',
  },
  // Andromeda Galaxy (M31) — elongated hazy oval visible to naked eye
  {
    id: 'm31',
    raDeg: 10.68,
    decDeg: 41.27,
    radiusRad: 0.044,
    aspect: 0.36,
    angleRad: 0.65,
    color: [0.95, 0.88, 0.78],
    intensity: 0.34,
    kind: 'galaxy',
  },
  // Orion Nebula (M42) — faint rosy-violet knot in Orion's Sword
  {
    id: 'm42',
    raDeg: 83.82,
    decDeg: -5.39,
    radiusRad: 0.022,
    aspect: 0.85,
    angleRad: 0.2,
    color: [0.88, 0.60, 0.84],
    intensity: 0.36,
    kind: 'nebula',
  },
  // Pleiades (M45) — icy blue reflection haze around the Seven Sisters
  {
    id: 'm45',
    raDeg: 56.75,
    decDeg: 24.12,
    radiusRad: 0.032,
    aspect: 0.90,
    angleRad: 0.0,
    color: [0.58, 0.78, 1.0],
    intensity: 0.32,
    kind: 'cluster',
  },
  // Double Cluster (h & chi Persei)
  {
    id: 'double_cluster',
    raDeg: 34.90,
    decDeg: 57.12,
    radiusRad: 0.024,
    aspect: 0.70,
    angleRad: 0.3,
    color: [0.76, 0.86, 1.0],
    intensity: 0.22,
    kind: 'cluster',
  },
  // Omega Centauri — brightest globular cluster in the sky
  {
    id: 'omega_cen',
    raDeg: 201.70,
    decDeg: -47.48,
    radiusRad: 0.020,
    aspect: 1.0,
    angleRad: 0.0,
    color: [0.95, 0.90, 0.80],
    intensity: 0.32,
    kind: 'cluster',
  },
  // Carina Nebula (NGC 3372)
  {
    id: 'carina',
    raDeg: 161.27,
    decDeg: -59.87,
    radiusRad: 0.032,
    aspect: 0.78,
    angleRad: 0.5,
    color: [0.90, 0.68, 0.76],
    intensity: 0.28,
    kind: 'nebula',
  },
  // Lagoon Nebula (M8) near Sagittarius spout
  {
    id: 'm8',
    raDeg: 270.92,
    decDeg: -24.38,
    radiusRad: 0.020,
    aspect: 0.82,
    angleRad: 0.1,
    color: [0.94, 0.72, 0.76],
    intensity: 0.26,
    kind: 'nebula',
  },
  // Beehive Cluster (M44 / Praesepe) in Cancer
  {
    id: 'm44',
    raDeg: 130.10,
    decDeg: 19.67,
    radiusRad: 0.026,
    aspect: 0.95,
    angleRad: 0.0,
    color: [0.80, 0.86, 0.98],
    intensity: 0.18,
    kind: 'cluster',
  },
  // Coalsack Dark Nebula — dark dust cloud right beside Crux (Southern Cross)
  {
    id: 'coalsack',
    raDeg: 192.5,
    decDeg: -62.6,
    radiusRad: 0.068,
    aspect: 0.72,
    angleRad: -0.35,
    color: [0.0, 0.0, 0.0],
    intensity: 0.88,
    kind: 'dark',
  },
];
