const cors = require('micro-cors')()

import db  from "../../../components/db"
import lib from "../../../components/lib"

const { User, Session, Transaction, Collect, Membership, Lot } = db
const { error, success } = lib
// const { error, success, model } = lib

// models
// const T = ['date', 'name', 'type', 'value']


const transactions = async (req, res) => {

  let { session } = req.query

  // valid session
  session = await Session.findOne({ value: session })
  if(!session) return res.json(error('invalid session'))

  // get USER
  const user = await User.findOne({ id: session.id })
  console.log({ user })

  const users = await User.find({})

  // get TRANSACTIONS
  // let transactions = await Transaction.find({ userId: user.id, virtual: {$in: [null, false]} })
  let transactions = await Transaction.find({ user_id: user.id })
  console.log({ transactions })

  const collects = await Collect.find({ userId: user.id })
  const collectMap = new Map(collects.map(c => [c.id, c]))

  // pagos con saldo de ventas: enlazar cada salida con la venta que pagó
  // para poder explicar el movimiento (comprador, precio y cómo se pagó el resto)
  const payIds = transactions
    .filter(t => t.type == 'out' && /^sale /.test(t.name || ''))
    .map(t => t.id)

  let sales = []
  if(payIds.length) {
    const memberships = await Membership.find({ transactions: { $in: payIds } })
    const lots        = await Lot.find({ transactions: { $in: payIds } })
    sales = [...memberships, ...lots]
  }

  const money = n => Number(n || 0).toFixed(2)

  transactions = transactions.map(a => {

    if(!a.name && a.collectId) {
      const c = collectMap.get(a.collectId)
      if(c && !c.cash) {
        a.name = 'collect-cash'
      } else {
        a.name = 'collect'
      }
    } else if(a.name == 'collect' && a.collectId) {
      const c = collectMap.get(a.collectId)
      if(c && !c.cash) {
        a.name = 'collect-cash'
      }
    }

    const sale = sales.find(s => (s.transactions || []).includes(a.id))

    if(sale) {
      const paid  = transactions
        .filter(t => sale.transactions.includes(t.id))
        .reduce((sum, t) => sum + t.value, 0)
      const rest  = Math.max((sale.price || 0) - paid, 0)
      const buyer = (sale.buyer && sale.buyer.name ? sale.buyer.name : '').trim()
      const how   = sale.pay_method == 'cash' ? 'efectivo' : 'transferencia bancaria'

      let detail = `${sale.name} (S/ ${money(sale.price)}): saldo S/ ${money(paid)}`
      if(rest > 0) detail += ` + ${how} S/ ${money(rest)}`

      return { ...a, user_name: buyer || 'Comprador sin nombre', desc: a.desc || detail }
    }

    if(a._user_id) {

      const u = users.find(e => e.id == a._user_id)

      const user_name = u ? (u.name + ' ' + u.lastName) : 'Usuario desconocido'
      return { ...a, user_name }

    }

    return { ...a }
  })

  // response
  return res.json(success({
    name:       user.name,
    lastName:   user.lastName,
    affiliated: user.affiliated,
    _activated: user._activated,
    activated:  user.activated,
    plan:       user.plan,
    country:    user.country,
    photo:      user.photo,
    tree:       user.tree,

    transactions,
  }))
}

module.exports = cors(transactions)
