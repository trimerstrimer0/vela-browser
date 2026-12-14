import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync } from 'node:fs'
import pngToIco from 'png-to-ico'
const svg = readFileSync('assets/vela.svg', 'utf8')
const images = [256, 128, 64, 48, 32, 24, 16].map((width) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng(),
)
writeFileSync('assets/vela.ico', await pngToIco(images))
