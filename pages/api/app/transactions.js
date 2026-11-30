const cors = require('micro-cors')()

import db  from "../../../components/db"
import lib from "../../../components/lib"

const { User, Session, Transaction, Collect } = db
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
