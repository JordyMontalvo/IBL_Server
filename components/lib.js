import Cors from 'cors'
import cron from 'node-cron'
import trialogic from './trialogic-report' // Monitoreo Trialogic: inerte sin TRIALOGIC_INGEST_URL

class Lib {

  constructor() {
    this.cors = Cors({ methods: ['GET', 'POST'] })

    this.midd = this.midd.bind(this)
  }

  rand ()       { return Math.random().toString(36).substr(2) }
  error(msg)    { return { error: true, msg }}
  success(opts) { return { error: false, ...opts }}

  midd(req, res) {
    // Reporta 5xx y peticiones lentas (Vercel Hobby corta a los 10 s) sin alterar la respuesta.
    trialogic.monitorRequest(req, res, { slowMs: 8000, serverless: true })

    return new Promise((resolve, reject) => {
      this.cors(req, res, (result) => {
        if (result instanceof Error) return reject(result)
        return resolve(result)
      })
    })
  }

  acum(a, query, field) {

    const x = Object.keys(query)[0]
    const y = Object.values(query)[0]

    return a
      .filter(i => i[x] == y)
      .map(i => i[field])
      .reduce((a, b) => a + b, 0)
  }

  ids(a) {
    return a.map(i => i.userId)
  }
  _ids(a) {
    return a.map(i => i.id)
  }
  parent_ids(a) {
    return a.map(i => i.parentId)
  }

  map(a) {
    return new Map(a.map(i => [i.id, i]))
  }
  _map(a) {
    return new Map(a.map(i => [i.userId, i]))
  }

  model(obj, model) {
    let ret = {}

    for(let key in obj)
      if(model.includes(key))
        ret[key] = obj[key]

    return ret
  }

  money(n) { return Math.round(n * 100) / 100 }

  // Ejecuta fn con la cuenta bloqueada, para que dos operaciones de la misma persona no
  // gasten el mismo saldo a la vez.
  async withLock(User, userId, fn) {
    const token = this.rand()

    for (let attempt = 0; attempt < 10; attempt++) {
      // un candado de más de 30 s quedó huérfano (el proceso se cortó) y se puede tomar
      if (await User.lock(userId, token, new Date(Date.now() - 30000))) {
        try {
          return await fn()
        } finally {
          await User.unlock(userId, token)
        }
      }
      await new Promise(resolve => setTimeout(resolve, 300))
    }

    return this.error('Hay otra operación en curso en tu cuenta. Intenta de nuevo en unos segundos.')
  }

  // Descuenta del saldo hasta cubrir `price`. Usa primero el saldo no disponible (solo si
  // useVirtual) y luego el disponible.
  // Devuelve { ids, amounts: [noDisponible, disponible, restante], rollback }.
  async payWithBalance(Transaction, userId, price, name, { useVirtual = true } = {}) {
    const transactions = await Transaction.find({ user_id: userId })

    const balanceOf = (virtual) => this.money(transactions
      .filter(t => Boolean(t.virtual) === virtual && (t.type === 'in' || t.type === 'out'))
      .reduce((sum, t) => sum + (t.type === 'in' ? t.value : -t.value), 0))

    const take = (balance, pending) => this.money(Math.max(Math.min(balance, pending), 0))

    const a = useVirtual ? take(balanceOf(true), price) : 0
    const b = take(balanceOf(false), this.money(price - a))
    const c = this.money(price - a - b)

    const ids = []
    const rollback = async () => {
      for (const id of ids) await Transaction.delete({ id })
    }

    try {
      for (const [value, virtual] of [[a, true], [b, false]]) {
        if (!value) continue
        const id = this.rand()
        await Transaction.insert({ id, date: new Date(), user_id: userId, type: 'out', value, name, virtual })
        ids.push(id)
      }
    } catch (e) {
      await rollback()
      throw e
    }

    return { ids, amounts: [a, b, c], rollback }
  }

  async getBalances(Transaction, userId) {
    const transactions = await Transaction.find({ user_id: userId })
    
    let available = { total: 0, lote: 0, membresia: 0 }
    let unavailable = { total: 0, lote: 0, membresia: 0 }
    
    for(let t of transactions) {
       const val = (t.type === 'in' ? 1 : -1) * t.value
       const type = t.activation_type ? t.activation_type.toUpperCase() : 'MEMBRESÍA' // Default to Membresía if missing? Or null.
       
       if (t.virtual) {
          // Unavailable (Usually only INs are virtual)
          unavailable.total += val
          if(type === 'LOTE') unavailable.lote += val
          else unavailable.membresia += val
       } else {
          // Available
          available.total += val
          // For breakdown, we can only reliably track INs. OUTs are untyped.
          // BUT, if we want to show "Earnings", we consider INs.
          // If we want "Balance", we have to assume net.
          // Let's track INs separately for breakdown.
          if(t.type === 'in') {
             if(type === 'LOTE') available.lote += t.value
             else available.membresia += t.value
          }
       }
    }
    
    return { available, unavailable }
  }
}


import initCron from '../cron/index'

const lib = new Lib()
lib.cron = cron

// initCron()

export default lib
