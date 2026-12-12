import db  from "../../../components/db"
import lib from "../../../components/lib"

const { User, Session, Membership, Lot, Transaction, Office, Activation, Affiliation, Product } = db
const { error, success, midd, rand } = lib

// mes de la venta ("YYYY-MM") en hora de Perú
function periodOf(date) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Lima', year: 'numeric', month: 'numeric' })
    .formatToParts(new Date(date))
  const y = parts.find(p => p.type === 'year').value
  const m = parts.find(p => p.type === 'month').value.padStart(2, '0')
  return `${y}-${m}`
}

// número correlativo del comprobante: se asigna una sola vez y queda guardado en la venta
async function receiptNumber(sale) {
  if (sale.receipt_number) return sale.receipt_number

  const all = await Membership.find({})
  const last = all.reduce((max, m) => Math.max(max, Number(m.receipt_number) || 0), 0)
  const receipt_number = last + 1

  await Membership.update({ id: sale.id }, { receipt_number })
  return receipt_number
}

export default async (req, res) => {
  await midd(req, res)

  let { session } = req.query

  // valid session
  session = await Session.findOne({ value: session })
  if (!session) return res.json(error('invalid session'))

  const user = await User.findOne({ id: session.id })
  
  // historial de ventas: membresías vendidas personalmente por el socio
  if (req.method == 'GET') {
    const sellerIds = [user.id, String(user.id)]
    if (!isNaN(Number(user.id))) sellerIds.push(Number(user.id))

    // comprobante de una venta
    if (req.query.id) {
      const sale = await Membership.findOne({ id: req.query.id, $or: [{ sellerId: { $in: sellerIds } }, { userId: { $in: sellerIds } }] })
      if (!sale) return res.json(error('Venta no encontrada'))
      if (sale.status !== 'approved') return res.json(error('La boleta solo está disponible para ventas aprobadas'))

      return res.json(success({
        receipt: {
          number:     await receiptNumber(sale),
          date:       sale.date,
          name:       sale.name,
          price:      sale.price,
          pay_method: sale.pay_method || null,
          buyer: {
            name: (sale.buyer && sale.buyer.name) || '',
            dni:  (sale.buyer && sale.buyer.dni) || '',
          },
        },
      }))
    }

    const sales = (await Membership.find({ $or: [{ sellerId: { $in: sellerIds } }, { userId: { $in: sellerIds } }] }))
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .map(s => ({
        id:       s.id,
        date:     s.date,
        period:   periodOf(s.date),
        name:     s.name,
        price:    s.price,
        status:   s.status,
        voucher:  s.voucher || null,
        voucher2: s.voucher2 || null,
        bank:     s.bank || null,
        pay_method: s.pay_method || null,
        buyer: {
          name:  (s.buyer && s.buyer.name) || '',
          dni:   (s.buyer && s.buyer.dni) || '',
          phone: (s.buyer && s.buyer.phone) || '',
        },
      }))

    return res.json(success({ sales }))
  }


  if (req.method == 'POST') {
    let { 
      products, 
      office, 
      check, 
      voucher,
      voucher2,
      pay_method, 
      bank, 
      date, 
      voucher_number,
      voucher_number2,
      buyerData 
    } = req.body

    // solo se usa el saldo si la persona marcó la casilla
    const useBalance = check === true

    if (pay_method === 'bank' && voucher2 && !voucher_number2) {
      return res.json(error('Falta el número de operación del segundo comprobante de pago.'))
    }

    if (pay_method === 'bank') {
      const numbers = [voucher_number, voucher_number2]
        .filter((n) => n != null && String(n).trim() !== '')
        .map((n) => String(n).trim())

      if (numbers.length === 2 && numbers[0] === numbers[1]) {
        return res.json(error('Los dos comprobantes no pueden tener el mismo número de operación.'))
      }

      for (const vn of numbers) {
        // ignora espacios y ceros a la izquierda ("26" == "000000026")
        const core = vn.replace(/\s+/g, '').replace(/^0+/, '')
        const pattern = core ? { $regex: `^\\s*0*${core.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$` } : vn
        const query = { $or: [{ voucher_number: pattern }, { voucher_number2: pattern }], status: { $in: ['approved', 'pending'] } }
        const duplicated = await Activation.findOne(query)
          || await Affiliation.findOne(query)
          || await Membership.findOne(query)
          || await Lot.findOne(query)
        if (duplicated) {
          return res.json(error(`El número de operación "${vn}" ya ha sido registrado previamente. Por favor, verifica los datos.`))
        }
      }
    }

    // Find the product being purchased (assuming single product selection enforcement in UI)
    const selected = (products || []).find(p => p.total > 0)

    if (!selected) return res.json(error('No product selected'))

    // el precio, los puntos y el tipo salen de la base: no se confía en lo que envía la pantalla
    const product = await Product.findOne({ id: selected.id, deleted: { $ne: true } })
    const quantity = Number(selected.total)

    if (!product || !Number.isInteger(quantity) || !(Number(product.price) > 0)) {
      return res.json(error('El producto ya no está disponible. Actualiza la página.'))
    }

    const productType = String(product.type).toUpperCase()
    let type = null
    
    if (productType === 'TERRENO' || productType === 'LOTE') {
       type = 'LOTE'
    } else if (productType === 'MEMBRESÍA' || productType === 'MEMBRESIA') {
       type = 'MEMBRESÍA'
    }
    
    if (!type) {
      console.log('Invalid type received:', productType)
      return res.json(error('Invalid product type for this endpoint'))
    }

    const Collection = type === 'LOTE' ? Lot : Membership

    const price = lib.money(Number(product.price) * quantity)
    const points = (Number(product.points) || 0) * quantity

    // Pago con saldo + registro de la venta, con la cuenta bloqueada: el saldo se calcula y se
    // descuenta en la misma operación y, si guardar la venta falla, el descuento se deshace.
    const response = await lib.withLock(User, user.id, async () => {
      // evita reenvíos: misma venta (comprador + producto) en los últimos 10 minutos.
      // Va dentro del candado para que dos envíos simultáneos no pasen los dos.
      if (buyerData && buyerData.dni) {
        const since = new Date(Date.now() - 10 * 60 * 1000)
        const recent = await Collection.find({
          'buyer.dni': buyerData.dni,
          productId: product.id,
          status: { $in: ['pending', 'approved'] },
        })
        if (recent.some(r => new Date(r.date) >= since)) {
          return error('Ya se registró una venta igual hace pocos minutos. Revisa tus ventas antes de enviarla de nuevo.')
        }
      }

      let payment = null

      if (useBalance) {
        // en ventas solo se usa el saldo disponible
        payment = await lib.payWithBalance(Transaction, user.id, price, `sale ${type.toLowerCase()}`, { useVirtual: false })
      }

      const remaining = payment ? payment.amounts[2] : price
      const method = remaining > 0 && ['bank', 'cash'].includes(pay_method) ? pay_method : null

      if (remaining > 0 && !method) {
        if (payment) await payment.rollback()
        return error(useBalance
          ? 'El saldo no cubre el total. Elige transferencia o efectivo para pagar el resto.'
          : 'Seleccione Medio de Pago')
      }

      // los datos del comprobante solo se guardan si de verdad se paga por transferencia
      const byBank = method === 'bank'

      try {
        // Insert Sale Record
        await Collection.insert({
          id: rand(),
          date: new Date(),
          sellerId: user.id,
          name: product.name,
          price,
          points,
          voucher: remaining > 0 ? voucher || null : null,
          voucher2: remaining > 0 ? voucher2 || null : null,
          status: 'pending',
          buyer: buyerData,
          check: useBalance,
          amounts: payment ? payment.amounts : [0, 0, price],
          transactions: payment ? payment.ids : [],
          pay_method: method,
          bank: byBank ? bank : null,
          voucher_date: byBank ? date : null,
          voucher_number: byBank ? voucher_number : null,
          voucher_number2: byBank ? voucher_number2 || null : null,
          office,
          // Store additional product info if needed
          productId: product.id,
          productImg: product.img
        })
      } catch (e) {
        if (payment) await payment.rollback()
        throw e
      }

      return success()
    })

    // Update Office Stock (if applicable? Requirement didn't explicitly say Lotes have stock in Office, but let's assume we might need to decrement if it's inventory. 
    // However, Lotes might be unique. For now, skipping stock decrement in Office unless requested, as stock logic in activation.js checks office.products array index which might not match)

    return res.json(response)
  }
}
