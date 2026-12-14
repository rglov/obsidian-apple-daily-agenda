const {Plugin, MarkdownRenderChild, Notice} = require('obsidian')
const fs = require('fs/promises')
const path = require('path')
const {tmpdir} = require('os')
const run = require('util').promisify(require('child_process').execFile)
const clock = new Intl.DateTimeFormat(undefined, {hour:'numeric',minute:'2-digit'})

function agendaLink(el,text,target,workspace,source) {
  const anchor = el.createEl('a',{text,cls:'internal-link',attr:{href:target,'data-href':target}})
  anchor.onclick = evt => {
    evt.preventDefault()
    evt.stopPropagation()
    workspace.openLinkText(target,source,evt.metaKey || evt.ctrlKey)
  }
  return anchor
}

function agendaHeading(el,date,workspace,source) {
  const day = new Date(date+'T00:00:00Z')
  if (Number.isNaN(day.getTime())) return el.setText('📅 '+date)
  const label = day.toLocaleDateString('en-US',{dateStyle:'full',timeZone:'UTC'})
  const quarter = Math.floor(day.getUTCMonth()/3)+1
  const year = date.slice(0,4)
  const daily = path.basename(source,'.md') === date ? source.slice(0,-3) : date
  const thursday = new Date(day)
  thursday.setUTCDate(day.getUTCDate()+4-(day.getUTCDay() || 7))
  const weekYear = thursday.getUTCFullYear()
  const week = 1+Math.floor((thursday-Date.UTC(weekYear,0,1))/604800000)
  el.setText('📅')
  function link(text,target) {
    if (text !== label) el.appendText(' | ')
    agendaLink(el,text,target,workspace,source)
  }
  link(label,daily)
  link('Week '+week,'CALENDAR/WEEKLY/'+weekYear+'-W'+String(week).padStart(2,'0'))
  link(day.toLocaleDateString('en-US',{month:'long',timeZone:'UTC'}),'CALENDAR/MONTHLY/'+date.slice(0,7))
  link('Q'+quarter,'CALENDAR/QUARTERLY/'+year+'-Q'+quarter)
  link(year,'CALENDAR/YEARLY/'+year)
}

async function query(helper, date) {
  const dir = await fs.mkdtemp(path.join(tmpdir(),'daily-agenda-'))
  const file = path.join(dir,'result')
  try {
    await fs.writeFile(file,'',{mode:0o600})
    try {
      await run('/usr/bin/open',['-nWg','--stdout',file,helper,'--args',date],{timeout:120000})
    } catch (error) {
      if (error.killed) throw error
      const {stdout} = await run(path.join(helper,'Contents/MacOS/Agenda'),[date],{timeout:120000})
      await fs.writeFile(file,stdout)
    }
    const data = JSON.parse(await fs.readFile(file,'utf8'))
    if (data.error) throw new Error(data.error)
    return data
  } finally {
    await fs.rm(dir,{recursive:true,force:true})
  }
}

const pad = n => String(n).padStart(2,'0')
function day(date) {
  return [date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-')
}
function literal(text) {
  return text.replace(/\s+/g,' ').replace(/[\\`*_{}\[\]<>#|~$]/g,'\\$&')
}

async function meetingNote(vault,event) {
  const start = new Date(event.start)
  const end = new Date(event.end - (event.allDay ? 1 : 0))
  const date = day(start)
  const time = event.allDay ? 'All day' : pad(start.getHours())+pad(start.getMinutes())
  const title = Array.from(event.title.replace(/[\\/:*?"<>|#\[\]^\x00-\x1f]/g,' ')
    .replace(/\s+/g,' ').trim()).slice(0,48).join('').replace(/[. ]+$/,'') || 'Untitled'
  const base = 'Meetings/'+date+' '+time+' - '+title
  const key = require('crypto').createHash('sha256')
    .update(JSON.stringify([event.calendar,event.start,event.allDay,event.title])).digest('hex')
  const marker = '<!-- apple-agenda '+key+' -->'
  const range = day(end) === date ? '' : ' – [['+day(end)+']]'
  const when = event.allDay ? range+' · All day' :
    ' · '+clock.format(start)+(range ? range+' · ' : ' – ')+clock.format(end)
  const body = [
    marker,'# '+literal(event.title || 'Untitled'),'',
    '[['+date+']]'+when,'','Calendar · '+literal(event.calendar),'',
    '## Notes','','','## Decisions','','','## Action items','','- [ ] ',''
  ].join('\n')
  if (!vault.getAbstractFileByPath('Meetings')) await vault.createFolder('Meetings')
  for (let i=1; ; i++) {
    const filename = base+(i===1 ? '' : ' ('+i+')')+'.md'
    const file = vault.getAbstractFileByPath(filename)
    if (!file) return vault.create(filename,body)
    if (file.extension==='md' && (await vault.cachedRead(file)).includes(marker)) return file
  }
}

function weekDates(name) {
  const match = /^(\d{4})-W(\d{2})$/.exec(name)
  if (!match) return null
  const year = Number(match[1])
  const jan4 = new Date(year,0,4,12)
  const monday = 4 - (jan4.getDay()+6)%7 + 7*(Number(match[2])-1)
  if (new Date(year,0,monday+3).getFullYear() !== year) return null
  return Array.from({length:7},(_,i)=>day(new Date(year,0,monday+i,12)))
}

function monthDates(name) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(name)) return null
  const last = new Date(name+'-01T12:00:00')
  last.setMonth(last.getMonth()+1,0)
  return Array.from({length:last.getDate()},(_,i)=>name+'-'+pad(i+1))
}

class Agenda extends MarkdownRenderChild {
  renderEvents(body,{events,from,to}) {
    if (!this.month && !events.length) body.createDiv({text:'No events scheduled.'})
    for (const event of events) {
      const start = event.start < from ? 'Earlier' : clock.format(event.start)
      const end = event.end > to ? 'Next day' : clock.format(event.end)
      const time = event.allDay ? 'All day' : start+' – '+end
      let note
      if (this.month) {
        note = body.createEl('button',{cls:'ada-event'})
        note.createEl('small',{text:event.allDay ? time : start})
        note.createEl('span',{text:event.title})
        note.title = event.title+' · '+time+' · '+event.calendar+' — Open meeting note'
      } else {
        const row = body.createDiv({cls:'ada-row'})
        row.createEl('small',{text:time})
        const detail = row.createDiv()
        detail.createDiv({text:event.title})
        detail.createEl('small',{text:event.calendar})
        note = row.createEl('button',{text:'Meeting note'})
        note.title = 'Create or open meeting note'
      }
      note.onclick = async () => {
        note.disabled = true
        try {
          const file = await meetingNote(this.app.vault,event)
          await this.app.workspace.getLeaf('tab').openFile(file)
        } catch (error) {
          new Notice('Could not open meeting note. '+error.message)
        } finally { note.disabled = false }
      }
    }
  }

  onload() {
    const el = this.containerEl
    el.empty()
    const bar = el.createDiv({cls:'ada-bar'})
    const heading = bar.createEl('strong')
    const quarter = this.quarter
    if (quarter) {
      const [,year,q] = quarter
      heading.setText('📅 Q'+q+' · '+year)
      const grid = el.createDiv({cls:'ada-quarter'})
      const current = day(new Date()).slice(0,7)
      for (let i=1; i<=3; i++) {
        const month = year+'-'+pad((Number(q)-1)*3+i)
        const label = new Date(month+'-01T12:00:00').toLocaleDateString('en-US',{month:'long'})
        const card = grid.createDiv({cls:'ada-day'})
        const link = agendaLink(card,label,'CALENDAR/MONTHLY/'+month,this.app.workspace,this.source)
        if (month === current) link.setAttribute('aria-current','date')
      }
      return
    }
    const dates = this.month || this.week || [this.date]
    let count = dates.length
    if (this.month) {
      heading.setText('📅 '+new Date(dates[0]+'T12:00:00')
        .toLocaleDateString('en-US',{month:'long',year:'numeric'}))
    } else if (this.week) {
      heading.setText('📅 Week '+Number(this.date.slice(-2))+' · '+this.date.slice(0,4))
      const toggle = bar.createEl('button',{text:'Show 5 days'})
      toggle.onclick = () => {
        count = count === 7 ? 5 : 7
        toggle.setText(count === 7 ? 'Show 5 days' : 'Show 7 days')
        sections.slice(5).forEach(({section})=>section.hidden = count === 5)
        refresh(false)
      }
    } else agendaHeading(heading,this.date,this.app.workspace,this.source)
    const button = bar.createEl('button',{text:'Refresh'})
    const days = this.month ? el.createDiv({cls:'ada-month'}) : this.week ? el.createDiv({cls:'ada-week'}) : el
    if (this.month) {
      for (const label of ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']) {
        days.createEl('strong',{text:label})
      }
    }
    const sections = dates.map((date,index)=>{
      const section = days.createDiv()
      if (this.month || this.week) {
        if (this.month && index === 0) {
          section.style.gridColumnStart = String(1+(new Date(date+'T12:00:00').getDay()+6)%7)
        }
        const link = section.createEl('a',{cls:'internal-link',text:this.month ? String(index+1) : new Date(date+'T12:00:00')
          .toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})})
        const target = this.app.vault.getAbstractFileByPath(date+'.md') ? date : 'CALENDAR/DAILY/'+date
        link.setAttribute('href',target)
        link.setAttribute('data-href',target)
        link.onclick = evt=>{
          evt.preventDefault()
          evt.stopPropagation()
          this.app.workspace.openLinkText(target,this.source,evt.metaKey || evt.ctrlKey)
        }
        section.addClass('ada-day')
        if (new Date(date+'T12:00:00').toDateString() === new Date().toDateString()) link.setAttribute('aria-current','date')
      }
      return {date,section,body:section.createDiv({text:this.month ? '…' : 'Loading calendar…'})}
    })
    const refresh = async (force=true) => {
      if (button.disabled) return
      button.disabled = true
      try {
        for (let i=0; i<count && !this.stopped; i++) {
          const {date,body} = sections[i]
          if (!force && body.childElementCount) continue
          try {
            const result = await query(this.helper,date)
            body.empty()
            this.renderEvents(body,result)
          } catch (err) {
            body.setText('Calendar unavailable. '+err.message)
          }
        }
      } finally { button.disabled = false }
    }
    button.onclick = () => refresh()
    refresh()
    this.registerInterval(window.setInterval(() => {
      if (!document.hidden && el.isConnected) refresh()
    },300000))
  }
  onunload() { this.stopped = true }
}
module.exports = class extends Plugin {
  onload() {
    this.registerMarkdownCodeBlockProcessor('apple-agenda',(source,el,ctx)=>{
      const date = source.trim() || path.basename(ctx.sourcePath,'.md')
      const week = weekDates(date)
      const month = monthDates(date)
      const quarter = /^(\d{4})-Q([1-4])$/.exec(date)
      if (!month && !week && !quarter && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return el.setText('Calendar requires a YYYY-MM-DD, YYYY-MM, YYYY-Www or YYYY-Q1 through YYYY-Q4 note name or date inside the block.')
      const child = new Agenda(el)
      child.source = ctx.sourcePath
      child.app = this.app
      child.date = date
      child.week = week
      child.month = month
      child.quarter = quarter
      child.helper = path.join(this.app.vault.adapter.getBasePath(),this.manifest.dir,'Agenda.app')
      ctx.addChild(child)
    })
  }
}
