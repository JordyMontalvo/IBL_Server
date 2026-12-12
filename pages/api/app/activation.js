import db  from "../../../components/db"
import lib from "../../../components/lib"

const { User, Session, Product, Activation, Affiliation, Membership, Lot, Office, Transaction, Setting } = db
const { error, success, midd, map, rand, acum } = lib


export default async (req, res) => {
  await midd(req, res)

  let { session } = req.query

  // valid session
  session = await Session.findOne({ value: session })
  if(!session) return res.json(error('invalid session'))

  // check verified
  const user = await User.findOne({ id: session.id })
  console.log(user.plan)

  // get plans
  let _products = await Product.find({ deleted: { $ne: true } })

  if(!user.activated) {
    _products = _products.filter((p) => p.type != 'Promoción')
  }



  // let i

  // if(user.plan == 'basic')    i = 0
  // if(user.plan == 'standard') i = 1
  // if(user.plan == 'business') i = 2
  // if(user.plan == 'master')   i = 3
  // console.log({i})

  // _products.forEach(p => {
  //   const price = p.price
  //   console.log(p.name)
  //   console.log(p.price)
  //   console.log('')

  //   p.price = p.price[i]
  // })

  const profit = user.profit ? user.profit : 0


  // get transactions
  const  transactions = await Transaction.find({ user_id: user.id, virtual: {$in: [null, false]} })
  const _transactions = await Transaction.find({ user_id: user.id, virtual:              true    })

  const  ins  = acum( transactions, {type: 'in' }, 'value')
  const  outs = acum( transactions, {type: 'out'}, 'value')
  const _ins  = acum(_transactions, {type: 'in' }, 'value')
  const _outs = acum(_transactions, {type: 'out'}, 'value')

  const  balance =  ins -  outs
  const _balance = _ins - _outs



  if(req.method == 'GET') {

    const offices = await Office.find({})

    // bancos habilitados desde el administrador
    const bankSetting = await Setting.findOne({ key: 'banks' })
    const banks = (bankSetting && Array.isArray(bankSetting.banks) ? bankSetting.banks : [])
      .filter(b => b.active)
      .map(b => b.name)


    // response
    return res.json(success({
      name:       user.name,
      lastName:   user.lastName,
      affiliated: user.affiliated,
      activated:  user.activated,
     _activated:  user._activated,
      plan:       user.plan,
      country:    user.country,
      photo:      user.photo,
      tree:       user.tree,
      
      products:  _products,
      points:     user.points,
      profit,
      offices,
      banks,

      balance,
     _balance,
    }))
  }

  if(req.method == 'POST') {

    let { products, office, check, voucher, voucher2, pay_method, bank, date, voucher_number, voucher_number2 } = req.body
    // let { products, voucher, office } = req.body

    if (pay_method === 'bank' && voucher2 && !voucher_number2) {
      return res.json(error('Falta el número de operación del segundo comprobante de pago.'))
    }

    if (pay_method === 'bank') {
      const bankSetting = await Setting.findOne({ key: 'banks' })
      const activeBanks = (bankSetting && Array.isArray(bankSetting.banks) ? bankSetting.banks : []).filter(b => b.active)
      if (activeBanks.length && !activeBanks.some(b => b.name === bank)) {
        return res.json(error('Selecciona un banco válido.'))
      }

      const numbers = [voucher_number, voucher_number2]
        .filter((n) => n != null && String(n).trim() !== '')
        .map((n) => String(n).trim())

      if (numbers.length === 2 && numbers[0] === numbers[1]) {
        return res.json(error('Los dos comprobantes no pueden tener el mismo número de operación.'))
      }

      for (const vn of numbers) {
        const query = { $or: [{ voucher_number: vn }, { voucher_number2: vn }], status: { $in: ['approved', 'pending'] } }
        const duplicated = await Activation.findOne(query)
          || await Affiliation.findOne(query)
          || await Membership.findOne(query)
          || await Lot.findOne(query)
        if (duplicated) {
          return res.json(error(`El número de operación "${vn}" ya ha sido registrado previamente. Por favor, verifica los datos.`))
        }
      }
    }

    // el precio y los puntos salen de la base: no se confía en lo que envía la pantalla
    const catalog = await Product.find({ deleted: { $ne: true } })
    const items = []

    for (const item of (products || [])) {
      const doc = catalog.find(p => p.id === item.id)

      if (!(item.total > 0)) {
        items.push(item)
        continue
      }

      const allowed = doc && (user.activated || doc.type != 'Promoción')
      if (!allowed || !Number.isInteger(Number(item.total)) || !(Number(doc.price) >= 0)) {
        return res.json(error('El producto ya no está disponible. Actualiza la página.'))
      }

      items.push({
        ...item,
        name:   doc.name,
        type:   doc.type,
        price:  Number(doc.price),
        points: Number(doc.points) || 0,
        total:  Number(item.total),
      })
    }

    products = items.map(p => p.total > 0 ? p : { ...p, total: 0 })

    if (!products.some(p => p.total > 0)) return res.json(error('Seleccione productos'))

    const points = products.reduce((a, b) => a + (b.total ? b.points * b.total : 0), 0)
    // const points = products.reduce((a, b) => a + (b.val ? b.val : b.price) * b.total, 0)

    const total  = products.reduce((a, b) => a + b.total, 0)
    // const _total = products.reduce((a, b) => a + (b.desc ? b.total : 0), 0)
    // console.log({ _total })


    const price = lib.money(products.reduce((a, b) => a + (b.total ? b.price * b.total : 0), 0))

    // let __total = _total
    // if(__total % 2) {
    //   console.log('impar')
    //   __total -= 1
    // }
    // let desc = __total / 2 * 10
    // console.log({ desc })
    // price = price - desc

    // solo se usa el saldo si la persona marcó la casilla
    const useBalance = check === true

    let transactions = []
    let amounts
    let c = price // lo que queda por pagar después de usar el saldo

    // Pago con saldo + registro de la activación, con la cuenta bloqueada: el saldo se calcula y
    // se descuenta en la misma operación y, si guardar la activación falla, el descuento se deshace.
    const response = await lib.withLock(User, user.id, async () => {
      let payment = null

      if(useBalance) {
        payment = await lib.payWithBalance(Transaction, user.id, price, 'activation')
        transactions = payment.ids
        amounts = payment.amounts
        c = payment.amounts[2]
      }

      const method = c > 0 && ['bank', 'cash'].includes(pay_method) ? pay_method : null

      if(c > 0 && !method) {
        if(payment) await payment.rollback()
        return error(useBalance
          ? 'El saldo no cubre el total. Elige transferencia o efectivo para pagar el resto.'
          : 'Seleccione Medio de Pago')
      }

      // los datos del comprobante solo se guardan si de verdad se paga por transferencia
      const byBank = method === 'bank'
      const status = (useBalance && c === 0) ? 'approved' : 'pending'

      try {
        // save new activation
        await Activation.insert({
          id:     rand(),
          date:   new Date(),
          userId: user.id,
          products,
          price,
          points,
          total,
          // _total,
          check: useBalance,
          voucher: c > 0 ? voucher || null : null,
          voucher2: c > 0 ? voucher2 || null : null,
          transactions,
          amounts: amounts || [0, 0, price],
          office,
          status,
          delivered: false,

          pay_method: method,
          bank: byBank ? bank : null,
          voucher_date: byBank ? date : null,
          voucher_number: byBank ? voucher_number : null,
          voucher_number2: byBank ? voucher_number2 || null : null,
        })
      } catch(e) {
        if(payment) await payment.rollback()
        throw e
      }

      return success()
    })

    if(response.error) return res.json(response)

    const isFullBalance = useBalance && c === 0

    if (isFullBalance) {
      let closuresToAdd = 0
      for (let p of (products || [])) {
        if (p.total > 0) {
          const productDoc = (await Product.findOne({ id: p.id })) || (await Product.findOne({ name: p.name }))
          let duration = 1
          if (productDoc && productDoc.duration) {
            duration = Number(productDoc.duration)
          } else if (p.duration) {
            duration = Number(p.duration)
          } else {
            const normName = String(p.name || '').toUpperCase()
            if (normName.includes('ANUAL')) duration = 12
            else if (normName.includes('MENSUAL')) duration = 1
          }
          closuresToAdd = Math.max(closuresToAdd, duration)
        }
      }
      if (closuresToAdd === 0) closuresToAdd = 1

      const currentClosures = Math.max(user.closures_left || 0, 0)
      const closures_left = currentClosures + closuresToAdd
      const points_total = (user.points || 0) + (points || 0)

      await User.update({ id: user.id }, {
        activated: true,
        _activated: true,
        points: points_total,
        closures_left,
      })

      // Liberar todo el saldo retenido (saldo no disponible a disponible) de forma atomica
      const userIds = [user.id]
      if (typeof user.id === 'string' && !isNaN(Number(user.id))) userIds.push(Number(user.id))
      if (typeof user.id === 'number') userIds.push(String(user.id))

      await Transaction.updateMany(
        { user_id: { $in: userIds }, virtual: true },
        { virtual: false }
      )
    }

    // response
    return res.json(success())
  }
}
