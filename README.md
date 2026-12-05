# Pixel Drone Racer

Prototyp eines Retro-Pixel-Art-3D-Drohnenrennspiels, **ganz ohne Polygone**.

![Screenshot](docs/fpv.png)

## Spielen

**Online:** https://pupi-93.github.io/pixel-drone-racer/

Auf dem Handy: Seite öffnen, quer halten, antippen. Für echtes Vollbild
„Zum Home-Bildschirm hinzufügen“ (iOS: Teilen-Menü, Android: Browser-Menü):
Dann startet das Spiel wie eine App, im Querformat und ohne Browserleiste.

Lokal: keine Abhängigkeiten, kein Build. `python3 -m http.server` und dann http://localhost:8000.

## Deployment

Jeder Push auf `main` deployt automatisch über GitHub Actions
(`.github/workflows/pages.yml`) nach GitHub Pages. Einmalig nötig:
*Settings → Pages → Source: GitHub Actions*.

## Steuerung

Wie bei einer Spielzeug-Drohne mit Fernbedienung (Mode 2):
Die Drohne startet am Boden. Per Knopf abheben, fliegen, landen.
Lässt du die Sticks los, gleitet die Drohne aus und schwebt. Leichter Wind lässt sie etwas driften.

| | Linker Stick | Rechter Stick |
|---|---|---|
| hoch / runter | steigen / sinken | vorwärts / rückwärts fliegen |
| links / rechts | drehen | seitwärts fliegen |

**Fernbedienungs-Knöpfe** (wie bei Spielzeug-Drohnen):

| Knopf | Taste | Gamepad | Funktion |
|---|---|---|---|
| TAKEOFF / LAND | T | A | Motoren an und auf Schwebehöhe steigen bzw. sanft landen (linker Stick hoch startet auch) |
| SPEED 1/2/3 | V | X | Geschwindigkeitsstufe langsam / mittel / schnell |
| FLIP | F | B | 360°-Überschlag (ab ca. 3,5 m Höhe; Richtung über rechten Stick links/rechts) |
| HEADLESS | H | Y | Rechter Stick steuert aus Pilotensicht, egal wohin die Drohne zeigt |

**Einstellungen** (SET-Button bzw. Taste O, Spiel pausiert, wird gespeichert):

* **Wind:** aus / leicht / stark mit Böen
* **Ausgleiten (Glide):** kurz / mittel / lang, wie weit die Drohne nach dem Loslassen nachgleitet
* **Gas-Stick:** *Auto* (federt zurück, Höhe wird gehalten) oder *Klassisch* (bleibt stehen, wo du ihn loslässt, ohne Höhenhaltung, du musst die Höhe selbst managen, wie bei einfachen Spielzeug-Drohnen)

**Handy/Tablet (quer halten):** Die beiden Joysticks sind unten links und rechts fest eingeblendet,
die Fernbedienungs-Knöpfe dazwischen. Tippst du weiter weg, springt der Stick unter deinen Daumen.
Buttons SET, CAM und RST oben rechts.

| Tastatur | Funktion |
|---|---|
| W / S | steigen / sinken |
| A / D | drehen |
| Pfeiltasten | vorwärts / rückwärts / seitwärts fliegen |
| C | Kamera: Verfolger ↔ FPV |
| R | Rennen neu starten |
| G | Ghost an/aus |
| M | Sound an/aus |
| O | Einstellungen |

Gamepad: gleiche Stick-Belegung (Mode 2), Start = Los.

Ziel: 3 Runden durch 12 Gates (das nächste Gate blinkt gelb). Fliegender Start: Die Rundenzeit läuft ab dem ersten Durchflug durch Gate 1.

**Ghost:** Deine beste Runde wird aufgezeichnet (20 Samples/s) und im Browser gespeichert. In jeder weiteren Runde fliegt sie als halbtransparente, cyanfarbene Drohne mit. An jedem Gate zeigt die Zwischenzeit `-0.31` (grün, schneller) bzw. `+0.42` (rot, langsamer) im Vergleich zum Ghost.

## Wie geht 3D ohne Polygone?

* **Voxel-Space-Rendering:** Die Welt ist eine 512×512 Heightmap plus Colormap.
  Für jede der 320 Bildschirmspalten wird ein Strahl von vorn nach hinten
  durch die Heightmap geschickt, und jede Höhe wird als vertikaler Pixelstreifen
  gezeichnet (Y-Buffer-Verdeckung). Rollen = Scherung pro Spalte, Nicken = Horizont-Offset.
* **Prozedurale Welt:** Tileable fBm-Value-Noise und Ridge-Noise; die Rennstrecke ist ein
  geschlossener Catmull-Rom-Spline, der als Schlucht/Damm in das Terrain „gefräst“ wird.
  Voxel-Bäume, Wasser, Fels, Schnee.
* **Pixel-Look:** 320×180 Renderauflösung, feste Farbpaletten mit Bayer-Dithering,
  gestufter, gedithrter Nebel und eine Wolkentextur am Himmel.
* **Gates & Drohne:** Die Ringe werden Punkt für Punkt projiziert und mit einem
  Pro-Pixel-Tiefenpuffer gegen das Terrain getestet; die Drohne in der Verfolgerkamera ist ein Pixel-Sprite.
* **Flugmodell:** Spielzeug-Drohne: Sticks geben Geschwindigkeiten vor (mit Expo-Kurve), Höhen- und Positionshaltung beim Loslassen, sichtbare Neigung aus der Beschleunigung, Terrainkollision.

Alles steckt in `src/main.js` (~650 Zeilen, Vanilla JS, Canvas 2D).

## Ideen für danach

* Mehrere Strecken / Seeds
* Sport-/Acro-Modus für echte FPV-Steuerung
* Boost-Ringe, Gegner-Drohnen, Partikel (Staub bei Bodennähe)
* Touch-Steuerung fürs Handy
