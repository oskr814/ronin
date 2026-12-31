// Lee las líneas de un carrito de un CSV: nombre;precio;cantidad

function parsePrice(text) {
  const price = text.trim();
  // Con coma decimal, los puntos separan los miles: 1.250,00.
  const plain = price.includes(',') ? price.replaceAll('.', '').replace(',', '.') : price;

  return Math.floor(Number(plain) * 100);
}

export function parseCart(csv) {
  const lines = csv
    .split('\n')
    .filter((row) => row.trim() !== '')
    .map((row) => {
      const [name, price, quantity] = row.split(';');

      return { name: name.trim(), price: parsePrice(price), quantity: Number(quantity) };
    });

  return { lines };
}
