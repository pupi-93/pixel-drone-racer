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

| Taste | Funktion |
|---|---|
| W / S | Gas (Schub) |
| A / D | Gieren (Yaw) |
| Pfeil hoch/runter | Nicken (Pitch → vorwärts/rückwärts) |
| Pfeil links/rechts | Rollen (seitwärts) |
| C | Kamera: FPV ↔ Verfolgerkamera |
| R | Rennen neu starten |
| G | Ghost an/aus |
| M | Sound an/aus |

**Handy/Tablet (quer halten):** linker Stick hoch/runter = steigen/sinken, links/rechts = seitlich neigen; rechter Stick hoch/runter = nach vorne/hinten neigen, links/rechts = Drohne drehen (Stick entsteht dort, wo du den Finger aufsetzt). Buttons CAM und RST oben rechts.

Gamepad (Mode 2): linker Stick Gas/Yaw, rechter Stick Pitch/Roll, Start = Los.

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
* **Flugmodell:** Arcade-„Angle Mode“ mit Höhenassistenz, Drag und Terrainkollision.

Alles steckt in `src/main.js` (~650 Zeilen, Vanilla JS, Canvas 2D).

## Ideen für danach

* Mehrere Strecken / Seeds
* Acro-Modus für echte FPV-Steuerung
* Boost-Ringe, Gegner-Drohnen, Partikel (Staub bei Bodennähe)
* Touch-Steuerung fürs Handy
