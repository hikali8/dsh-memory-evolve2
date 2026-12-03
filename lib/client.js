/**
 * dsh-memory-evolve2 — 浏览器半：记忆面板 + 设置里的「DSH记忆」。
 *
 * 手写 bundel（无构建步骤）：require("react") 由宿主模块加载器给，
 * 其余全部自绘。所有数据从 /memory-evolve2/api/* 取，页面不碰磁盘。
 */
window.__ModuleLoader__.load({
	id: 'dsh-memory-evolve2',
	factory: (require) => {
		var module = { exports: {} }
		var exports = module.exports

		const React = require('react')
		const h = React.createElement

		const BT = String.fromCharCode(96)
		const FENCE = BT + BT + BT
		const API = '/memory-evolve2/api/'

		// 面板跟着会话走：槽位把当前会话 id 交给面板，每次请求都带上它。宿主拿这个 id
		// 反查该会话的工作区；不传的话宿主只能用「上一次见到的 cwd」，切换工区不会跟着变。
		let sessionId = ''

		function withSession(path) {
			if (sessionId === '') return path
			const sep = path.indexOf('?') === -1 ? '?' : '&'
			return path + sep + 'session=' + encodeURIComponent(sessionId)
		}

		const BASE = 'var(--dsh-content-font-size, 14px)'
		const size = (k) => 'calc(' + BASE + ' * ' + k + ')'
		const MUTED = { opacity: 0.62 }
		const BORDER = '1px solid color-mix(in srgb, currentColor 16%, transparent)'
		const SOFT = '1px solid color-mix(in srgb, currentColor 10%, transparent)'
		const PANEL_BG = 'color-mix(in srgb, currentColor 3%, transparent)'
		const ACCENT = 'var(--dsh-accent-color, #4d6bfe)'
		const DANGER = '#c0392b'
		const WARN = '#b8860b'
		// 左栏切换栏与右栏按钮区必须等高：两条都取这个值（= 两者较高的那条），谁也不许各自撑高
		const FOOT_H = 44
		const footBar = (extra) => ({ height: FOOT_H, boxSizing: 'border-box', borderTop: BORDER, display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, ...extra })

		/* ------------------------------------------------------------------ */
		/* 数据通道                                                            */
		/* ------------------------------------------------------------------ */

		// 路由整组 404（宿主还没重启、或插件刚更新）时响应体是空的，
		// res.json() 会抛 SyntaxError——换成一句人话，别让用户看一堆英文。
		const NO_HOST = { ok: false, error: '宿主没有响应这个接口：插件刚更新过的话，重启 dsh 才会挂上新路由。' }

		function readJson(res) {
			return res.json().catch(() => NO_HOST)
		}

		function getJson(path) {
			return fetch(API + withSession(path), { headers: { accept: 'application/json' } }).then(readJson).catch(() => NO_HOST)
		}

		function postJson(path, body) {
			const payload = sessionId === '' ? body || {} : { ...(body || {}), session: sessionId }
			return fetch(API + withSession(path), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload),
			}).then(readJson).catch(() => NO_HOST)
		}

		/* ------------------------------------------------------------------ */
		/* KaTeX：样式与字体已由宿主前端全局加载，这里只补一份库               */
		/* ------------------------------------------------------------------ */

		let katexPromise = null

		function ensureKatex() {
			if (typeof window.katex !== 'undefined') return Promise.resolve(window.katex)
			if (katexPromise !== null) return katexPromise
			katexPromise = new Promise((resolve) => {
				const el = document.createElement('script')
				el.src = '/memory-evolve2/katex.js'
				el.async = true
				el.onload = () => resolve(typeof window.katex === 'undefined' ? null : window.katex)
				el.onerror = () => resolve(null)
				document.head.appendChild(el)
			})
			return katexPromise
		}

		function mathNode(katex, tex, display) {
			if (katex !== null && katex !== undefined) {
				try {
					const html = katex.renderToString(tex, { displayMode: display === true, throwOnError: false, output: 'html' })
					return h('span', { style: { display: display === true ? 'block' : 'inline', overflowX: 'auto' }, dangerouslySetInnerHTML: { __html: html } })
				} catch (error) {
					/* 落到下面的原样显示 */
				}
			}
			return h('code', { style: { opacity: 0.8 } }, tex)
		}

		/* ------------------------------------------------------------------ */
		/* Markdown 渲染（够用即止：标题/列表/表格/引用/代码块/行内样式/公式） */
		/* ------------------------------------------------------------------ */

		const INLINE_CODE_RE = new RegExp(BT + '([^' + BT + ']+)' + BT)
		const CODE_FENCE_RE = new RegExp('^' + FENCE)

		function inline(text, katex, keyPrefix) {
			const out = []
			let rest = String(text)
			let seq = 0
			const push = (node) => out.push(node)
			while (rest.length > 0) {
				const math = nextInlineMath(rest)
				const code = INLINE_CODE_RE.exec(rest)
				const bold = /\*\*([^*]+)\*\*/.exec(rest)
				const cands = []
				if (math !== null) cands.push({ at: math.at, kind: 'math', data: math })
				if (code !== null) cands.push({ at: code.index, kind: 'code', data: code })
				if (bold !== null) cands.push({ at: bold.index, kind: 'bold', data: bold })
				if (cands.length === 0) {
					push(...emph(rest, katex, keyPrefix + 'e' + seq))
					break
				}
				cands.sort((a, b) => a.at - b.at)
				const hit = cands[0]
				if (hit.at > 0) push(...emph(rest.slice(0, hit.at), katex, keyPrefix + 'e' + seq))
				seq += 1
				if (hit.kind === 'math') {
					push(h(React.Fragment, { key: keyPrefix + 'm' + seq }, mathNode(katex, hit.data.tex, false)))
					rest = rest.slice(hit.data.end)
				} else if (hit.kind === 'code') {
					push(h('code', { key: keyPrefix + 'c' + seq, style: { padding: '0 4px', borderRadius: 4, background: PANEL_BG } }, hit.data[1]))
					rest = rest.slice(hit.data.index + hit.data[0].length)
				} else {
					push(h('strong', { key: keyPrefix + 'b' + seq }, hit.data[1]))
					rest = rest.slice(hit.data.index + hit.data[0].length)
				}
			}
			return out
		}

		function emph(text, katex, keyPrefix) {
			if (text === '') return []
			const parts = text.split(/(\*[^*\s][^*]*\*)/g)
			return parts
				.filter((part) => part !== '')
				.map((part, index) => {
					if (part.length > 2 && part.charAt(0) === '*' && part.charAt(part.length - 1) === '*') {
						return h('em', { key: keyPrefix + 'i' + index }, part.slice(1, -1))
					}
					return h(React.Fragment, { key: keyPrefix + 't' + index }, part)
				})
		}

		function nextInlineMath(text) {
			const paren = text.indexOf('\\(')
			const dollar = findDollarInline(text)
			if (paren < 0 && dollar === -1) return null
			if (paren >= 0 && (dollar < 0 || paren <= dollar)) {
				const close = text.indexOf('\\)', paren + 2)
				if (close < 0) return null
				return { at: paren, end: close + 2, tex: text.slice(paren + 2, close) }
			}
			const close = text.indexOf('$', dollar + 1)
			if (close < 0) return null
			return { at: dollar, end: close + 1, tex: text.slice(dollar + 1, close) }
		}

		function findDollarInline(text) {
			for (let i = 0; i < text.length; i += 1) {
				if (text.charAt(i) !== '$') continue
				if (text.charAt(i + 1) === '$') {
					i += 1
					continue
				}
				return i
			}
			return -1
		}

		function renderBlocks(text, katex) {
			const lines = String(text === undefined || text === null ? '' : text).split('\n')
			const out = []
			let i = 0
			let key = 0
			while (i < lines.length) {
				const line = lines[i]
				key += 1
				const k = 'b' + key

				if (line.trim() === '') {
					i += 1
					continue
				}

				if (CODE_FENCE_RE.test(line.trim())) {
					const body = []
					i += 1
					while (i < lines.length && !CODE_FENCE_RE.test(lines[i].trim())) {
						body.push(lines[i])
						i += 1
					}
					i += 1
					out.push(h('pre', { key: k, style: { padding: '10px 12px', borderRadius: 6, background: PANEL_BG, overflowX: 'auto', fontSize: size(0.9) } }, h('code', null, body.join('\n'))))
					continue
				}

				const heading = /^(#{1,6})\s+(.*)$/.exec(line)
				if (heading !== null) {
					const level = heading[1].length
					const px = [1.5, 1.28, 1.14, 1.04, 0.98, 0.94][level - 1]
					out.push(h('div', { key: k, style: { fontSize: size(px), fontWeight: 600, margin: '18px 0 8px' } }, inline(heading[2], katex, k)))
					i += 1
					continue
				}

				if (/^\s*([-*_])\1\1\s*$/.test(line)) {
					out.push(h('hr', { key: k, style: { border: 0, borderTop: BORDER, margin: '16px 0' } }))
					i += 1
					continue
				}

				// 行间公式：一整行 \[ ... \] （可能跨行）
				if (line.trim().indexOf('\\[') === 0) {
					const buf = []
					let cursor = i
					let chunk = line.trim().slice(2)
					while (cursor < lines.length) {
						const close = chunk.indexOf('\\]')
						if (close >= 0) {
							buf.push(chunk.slice(0, close))
							cursor += 1
							break
						}
						if (cursor > i) buf.push(chunk)
						else if (chunk !== '') buf.push(chunk)
						cursor += 1
						chunk = lines[cursor] === undefined ? '' : lines[cursor]
						if (cursor >= lines.length) break
					}
					out.push(h('div', { key: k, style: { margin: '12px 0', textAlign: 'center' } }, mathNode(katex, buf.join('\n'), true)))
					i = cursor
					continue
				}

				if (line.trim().indexOf('$$') === 0) {
					const body = []
					let cursor = i
					let first = line.trim().slice(2)
					if (first.indexOf('$$') >= 0) {
						out.push(h('div', { key: k, style: { margin: '12px 0', textAlign: 'center' } }, mathNode(katex, first.slice(0, first.indexOf('$$')), true)))
						i += 1
						continue
					}
					body.push(first)
					cursor += 1
					while (cursor < lines.length && lines[cursor].trim().indexOf('$$') !== 0) {
						body.push(lines[cursor])
						cursor += 1
					}
					cursor += 1
					out.push(h('div', { key: k, style: { margin: '12px 0', textAlign: 'center' } }, mathNode(katex, body.join('\n'), true)))
					i = cursor
					continue
				}

				if (/^\s*>\s?/.test(line)) {
					const body = []
					while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
						body.push(lines[i].replace(/^\s*>\s?/, ''))
						i += 1
					}
					out.push(
						h(
							'div',
							{ key: k, style: { borderLeft: '3px solid color-mix(in srgb, currentColor 22%, transparent)', paddingLeft: 12, margin: '10px 0', ...MUTED } },
							renderBlocks(body.join('\n'), katex),
						),
					)
					continue
				}

				const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
				if (bullet !== null) {
					const items = []
					while (i < lines.length) {
						const hit = /^\s*[-*+]\s+(.*)$/.exec(lines[i])
						if (hit === null) {
							if (lines[i].trim() === '' || /^\s{2,}/.test(lines[i])) {
								i += 1
								continue
							}
							break
						}
						items.push(hit[1])
						i += 1
					}
					out.push(
						h(
							'ul',
							{ key: k, style: { margin: '8px 0', paddingLeft: 22 } },
							items.map((item, index) => h('li', { key: k + 'i' + index, style: { margin: '4px 0' } }, inline(item, katex, k + 'i' + index))),
						),
					)
					continue
				}

				const ordered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line)
				if (ordered !== null) {
					const items = []
					const start = Number(ordered[1])
					while (i < lines.length) {
						const hit = /^\s*(\d+)[.)]\s+(.*)$/.exec(lines[i])
						if (hit === null) {
							if (lines[i].trim() === '' || /^\s{2,}/.test(lines[i])) {
								i += 1
								continue
							}
							break
						}
						items.push(hit[2])
						i += 1
					}
					out.push(
						h(
							'ol',
							{ key: k, start, style: { margin: '8px 0', paddingLeft: 24 } },
							items.map((item, index) => h('li', { key: k + 'i' + index, style: { margin: '4px 0' } }, inline(item, katex, k + 'i' + index))),
						),
					)
					continue
				}

				if (/^\s*\|.*\|\s*$/.test(line)) {
					const rows = []
					while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
						rows.push(splitRow(lines[i]))
						i += 1
					}
					const body = rows.filter((row) => !row.every((cell) => /^:?-{2,}:?$/.test(cell.trim())))
					out.push(
						h(
							'table',
							{ key: k, style: { borderCollapse: 'collapse', margin: '10px 0', fontSize: size(0.94) } },
							h(
								'tbody',
								null,
								body.map((row, r) =>
									h(
										'tr',
										{ key: k + 'r' + r },
										row.map((cell, c) =>
											h(
												r === 0 ? 'th' : 'td',
												{ key: k + 'c' + r + c, style: { border: SOFT, padding: '4px 8px', textAlign: 'left', fontWeight: r === 0 ? 600 : 400 } },
												inline(cell.trim(), katex, k + 'c' + r + c),
											),
										),
									),
								),
							),
						),
					)
					continue
				}

				const para = []
				while (i < lines.length && lines[i].trim() !== '' && !CODE_FENCE_RE.test(lines[i].trim()) && !/^#{1,6}\s/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i])) {
					para.push(lines[i])
					i += 1
				}
				out.push(h('p', { key: k, style: { margin: '8px 0', lineHeight: 1.72 } }, inline(para.join('\n'), katex, k)))
			}
			return out
		}

		function splitRow(line) {
			const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
			return trimmed.split('|')
		}

		/* ------------------------------------------------------------------ */
		/* 图标                                                                */
		/* ------------------------------------------------------------------ */

		function iconPath(paths) {
			return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' }, paths.map((d, index) => h('path', { key: index, d })))
		}

		const EDIT_ICON = () => iconPath(['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'])
		const SAVE_ICON = () => iconPath(['M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z', 'M17 21v-8H7v8', 'M7 3v5h8'])

		/* ------------------------------------------------------------------ */
		/* 记忆面板                                                            */
		/* ------------------------------------------------------------------ */

		/**
		 * 面板高度＝输入框之上剩下的那一段（记忆面板与待办面板共用同一套量法）。
		 * 输入框是绝对定位的覆盖层，父容器高度偏大；slot 外面那层是 display:contents，父元素量出来是 0。
		 * @param {{current: any}} rootRef - 面板根节点 ref。
		 * @returns {number} 高度（0 表示交给 CSS 的 100%）。
		 */
		function usePanelHeight(rootRef) {
			const [height, setHeight] = React.useState(0)
			React.useEffect(() => {
				const measure = () => {
					const el = rootRef.current
					if (el === null || el === undefined || typeof el.getBoundingClientRect !== 'function') return
					const own = el.getBoundingClientRect()
					let avail = 0
					// 第一依据：输入框上沿（覆盖层，父容器高度里含着它盖住的那段）
					const seat = findComposer(el)
					if (seat !== null) {
						const srect = seat.getBoundingClientRect()
						const above = Math.floor(srect.top - own.top)
						if (srect.height > 0 && above >= 160) avail = above
					}
					// 第二依据：父容器高度（display:contents 时量出来是 0，所以只当前提不了）
					if (avail === 0) {
						const parent = el.parentElement
						const pbox = parent !== null && parent !== undefined && typeof parent.getBoundingClientRect === 'function' ? parent.getBoundingClientRect() : null
						const ph = pbox === null ? 0 : Math.floor(pbox.height)
						if (ph >= 160) avail = ph
					}
					// 第三依据：窗口（最粗，只在上面两条都量不到时用）
					if (avail === 0) {
						const viewport = typeof window === 'undefined' ? 0 : window.innerHeight
						if (viewport) avail = Math.floor(viewport - own.top - 10)
					}
					// 任何依据都不许超过窗口下沿，否则 flex 会把它压回去、看起来又「过高」
					const viewportMax = typeof window === 'undefined' || !window.innerHeight ? 0 : Math.floor(window.innerHeight - own.top - 8)
					if (viewportMax > 0 && (avail === 0 || avail > viewportMax)) avail = viewportMax
					setHeight(avail >= 160 ? avail : 0)
				}
				measure()
				if (typeof window.addEventListener !== 'function') return undefined
				window.addEventListener('resize', measure)
				let observer = null
				const el = rootRef.current
				if (typeof ResizeObserver !== 'undefined' && el !== null && el !== undefined && el.parentElement) {
					observer = new ResizeObserver(measure)
					observer.observe(el.parentElement)
					const seat = findComposer(el)
					if (seat !== null) observer.observe(seat)
				}
				const timer = window.setTimeout(measure, 140)
				return () => {
					window.removeEventListener('resize', measure)
					window.clearTimeout(timer)
					if (observer !== null) observer.disconnect()
				}
			}, [])
			return height
		}

		/* ---------------- 日志日历：一天一份文件，按日期挑 ---------------- */

		const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六']
		const DAY_RE = /(\d{4})-(\d{2})-(\d{2})/

		function pad2(value) {
			return (value < 10 ? '0' : '') + String(value)
		}

		// 日期优先取宿主给的 date；旧宿主只给文件名，就从 2026-12-04.md 里抠
		function dayOfFile(row) {
			if (row === undefined || row === null) return ''
			const given = DAY_RE.exec(String(row.date === undefined || row.date === null ? '' : row.date))
			const hit = given !== null ? given : DAY_RE.exec(String(row.name === undefined || row.name === null ? '' : row.name))
			return hit === null ? '' : hit[0]
		}

		function todayKey() {
			const now = new Date()
			return String(now.getFullYear()) + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate())
		}

		function monthLabel(month) {
			if (month.length !== 7) return ''
			return month.slice(0, 4) + ' 年 ' + String(Number(month.slice(5, 7))) + ' 月'
		}

		function shiftMonth(month, delta) {
			const base = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 1)
			return String(base.getFullYear()) + '-' + pad2(base.getMonth() + 1)
		}

		// 月视图：月初之前补空格、末尾补满整周；返回 'YYYY-MM-DD' 或 null
		function monthGrid(month) {
			const year = Number(month.slice(0, 4))
			const index = Number(month.slice(5, 7)) - 1
			const lead = new Date(year, index, 1).getDay()
			const days = new Date(year, index + 1, 0).getDate()
			const cells = []
			for (let i = 0; i < lead; i += 1) cells.push(null)
			for (let day = 1; day <= days; day += 1) cells.push(month + '-' + pad2(day))
			while (cells.length % 7 !== 0) cells.push(null)
			return cells
		}
		function MemoryPanel(props) {
			const sid = (props && props.sessionId) || ''
			sessionId = sid
			const [tree, setTree] = React.useState(null)
			const [error, setError] = React.useState('')
			const [collapsed, setCollapsed] = React.useState({})
			const [path, setPath] = React.useState('')
			const [text, setText] = React.useState('')
			const [draft, setDraft] = React.useState('')
			const [mode, setMode] = React.useState('view')
			const [note, setNote] = React.useState('')
			const [busy, setBusy] = React.useState(false)
			const [pane, setPane] = React.useState('files')
			// 日志栏用：当前选中的是哪个文件（rel），以及它的正文
			const [dailyRel, setDailyRel] = React.useState('')
			const [dailyText, setDailyText] = React.useState('')
			const [dailyBusy, setDailyBusy] = React.useState(false)
			// 日志日期选择：自带一个日历浮层，日期上看得出哪几天有日志
			const [calOpen, setCalOpen] = React.useState(false)
			const [calMonth, setCalMonth] = React.useState('')
			const calRef = React.useRef(null)
			const [pending, setPending] = React.useState({ count: 0, items: 0, groups: [] })
			const [boxes, setBoxes] = React.useState({})
			const [katex, setKatex] = React.useState(null)
			const rootRef = React.useRef(null)
			const height = usePanelHeight(rootRef)

			React.useEffect(() => {
				let alive = true
				ensureKatex().then((lib) => {
					if (alive) setKatex(lib)
				})
				return () => {
					alive = false
				}
			}, [])

			const refresh = React.useCallback(() => {
				setError('')
				getJson('tree')
					.then((data) => {
						if (!data.ok) {
							setError(data.error || '读取失败')
							return
						}
						setTree(data)
						return getJson('pending').then((info) => {
							if (!info.ok) return
							setPending({ count: info.count, items: info.items, groups: info.groups })
							setBoxes((prev) => {
								const merged = {}
								for (const group of info.groups) merged[group.file] = prev[group.file] === undefined ? group.text : prev[group.file]
								return merged
							})
						})
					})
					.catch((e) => setError(String(e)))
			}, [sid])

			React.useEffect(() => {
				refresh()
			}, [refresh])

			const openFile = (file) => {
				setBusy(true)
				setMode('view')
				setNote('')
				setPane('files')
				getJson('file?path=' + encodeURIComponent(file))
					.then((data) => {
						if (!data.ok) {
							setError(data.error || '读取失败')
							return
						}
						setPath(data.path)
						setText(data.text)
						setDraft(data.text)
					})
					.catch((e) => setError(String(e)))
					.finally(() => setBusy(false))
			}

			const save = () => {
				setBusy(true)
				setNote('')
				postJson('file', { path, text: draft })
					.then((data) => {
						if (!data.ok) {
							setError(data.error || '保存失败')
							return
						}
						setText(draft)
						setMode('view')
						const issues = Array.isArray(data.issues) ? data.issues : []
						if (issues.length === 0) setNote('已保存' + (data.backup ? '（已备份）' : ''))
						else setNote((issues.some((row) => row.level === 'error') ? '已保存，但有问题：' : '已保存，提示：') + issues.map((row) => row.message).join('；'))
						refresh()
					})
					.catch((e) => setError(String(e)))
					.finally(() => setBusy(false))
			}

			// 手编辑之后按文件自己的写法重排一遍（编号、间距、条目 id、声明行）；
			// 会改内容的地方一律拒绝——这个按钮只整理格式，不动一个字。
			const normalize = () => {
				setBusy(true)
				setNote('')
				postJson('file/normalize', { path })
					.then((data) => {
						if (!data.ok) {
							setError(data.error || data.message || '规范化失败')
							return
						}
						setNote(String(data.message || '已规范化'))
						openFile(path)
					})
					.catch((e) => setError(String(e)))
					.finally(() => setBusy(false))
			}

			const confirmAll = () => {
				setBusy(true)
				setNote('')
				const edits = pending.groups.map((group) => ({ file: group.file, text: boxes[group.file] === undefined ? group.text : boxes[group.file] }))
				postJson('pending/confirm', { edits })
					.then((data) => {
						setNote(data.message || '')
						setPane('files')
						refresh()
					})
					.catch((e) => setError(String(e)))
					.finally(() => setBusy(false))
			}

			const discardAll = () => {
				setBusy(true)
				setNote('')
				postJson('pending/discard', {})
					.then((data) => {
						setNote(data.message || '')
						setPane('files')
						refresh()
					})
					.catch((e) => setError(String(e)))
					.finally(() => setBusy(false))
			}

			const allGroups = tree === null ? [] : tree.groups
			// 旧宿主把日志当成第五个分组（还没有 tree.daily）：从组里取数、并从树里滤掉，行为跟新版一致
			const legacyDaily = allGroups.find((group) => group.id === 'workspace-daily')
			const groups = allGroups.filter((group) => group.id !== 'workspace-daily')
			const nothing = tree !== null && groups.every((group) => group.files.length === 0)
			// 日志一天一份文件，独立成一栏（不进文件树）；顺序就是文件名的日期升序
			const dailyFiles = tree !== null && tree.daily !== undefined && Array.isArray(tree.daily.files) ? tree.daily.files : legacyDaily === undefined || !Array.isArray(legacyDaily.files) ? [] : legacyDaily.files
			const dailyIndex = dailyRel === '' ? -1 : dailyFiles.findIndex((row) => row.rel === dailyRel)
			const dailyRow = dailyIndex === -1 ? undefined : dailyFiles[dailyIndex]
			const openDaily = (rel) => {
				const row = dailyFiles.find((item) => item.rel === rel)
				if (row === undefined) return
				setPane('daily')
				setDailyRel(rel)
				setDailyBusy(true)
				getJson('file?path=' + encodeURIComponent(row.path))
					.then((data) => {
						setDailyText(data.ok === true ? String(data.text || '') : '读取失败：' + String(data.error || ''))
					})
					.catch((e) => setDailyText(String(e)))
					.finally(() => setDailyBusy(false))
			}
			const stepDaily = (delta) => {
				if (dailyFiles.length === 0) return
				const at = dailyIndex === -1 ? (delta > 0 ? -1 : dailyFiles.length) : dailyIndex
				const next = Math.min(dailyFiles.length - 1, Math.max(0, at + delta))
				if (next === dailyIndex) return
				openDaily(dailyFiles[next].rel)
			}
			React.useEffect(() => {
				if (pane !== 'daily' || dailyRel !== '' || dailyFiles.length === 0) return
				openDaily(dailyFiles[dailyFiles.length - 1].rel)
			}, [pane, dailyRel, dailyFiles.length])
			// 日期 → 那天的文件；一天可能既有日志又有当天待办，日历上按「日志」优先
			const dailyByDay = {}
			for (const row of dailyFiles) {
				const day = dayOfFile(row)
				if (day === '') continue
				const seen = dailyByDay[day]
				if (seen === undefined || (row.kind === 'log' && seen.kind !== 'log')) dailyByDay[day] = row
			}
			const openCalendar = () => {
				const anchored = dailyRow === undefined ? '' : dayOfFile(dailyRow)
				const last = dailyFiles.length === 0 ? '' : dayOfFile(dailyFiles[dailyFiles.length - 1])
				const day = anchored !== '' ? anchored : last !== '' ? last : todayKey()
				setCalMonth(day.slice(0, 7))
				setCalOpen(true)
			}
			const pickDay = (day) => {
				const row = dailyByDay[day]
				if (row === undefined) return
				setCalOpen(false)
				openDaily(row.rel)
			}
			// 点浮层外面就收起（浮层自己在 calRef 里，点它不算外面）
			React.useEffect(() => {
				if (!calOpen) return undefined
				const onDown = (event) => {
					const box = calRef.current
					if (box !== null && box !== undefined && box.contains(event.target) === true) return
					setCalOpen(false)
				}
				window.addEventListener('mousedown', onDown)
				return () => window.removeEventListener('mousedown', onDown)
			}, [calOpen])

			/* ---------------- 左栏：文件树 + 底部切换栏 ---------------- */

			const left = h(
				'div',
				{ style: { width: 248, minWidth: 208, borderRight: BORDER, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' } },
				h(
					'div',
					{ style: { padding: '9px 12px', borderBottom: BORDER, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 } },
					h('span', { style: { fontWeight: 600 } }, '记忆文件'),
					h(
						'span',
						{ style: { ...MUTED, fontSize: size(0.7), width: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: tree === null ? '' : tree.cwd },
						tree === null ? '' : '工作区 ' + tree.cwd,
					),
					h(
						'button',
						{ onClick: refresh, title: '重新扫描', style: { marginLeft: 'auto', cursor: 'pointer', border: SOFT, background: 'transparent', borderRadius: 6, padding: '2px 8px', color: 'inherit', fontSize: size(0.82) } },
						'刷新',
					),
				),
				h(
					'div',
					{ style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 0', opacity: pane === 'pending' ? 0.55 : 1 } },
					nothing
						? h('div', { style: { ...MUTED, fontSize: size(0.8), padding: '10px 12px', lineHeight: 1.6 } }, '这个工作区里一个记忆文件都没有。当前读的是上面那行路径。')
						: null,
					groups.map((group) =>
						h(
							'div',
							{ key: group.id },
							h(
								'div',
								{
									onClick: () => setCollapsed({ ...collapsed, [group.id]: !collapsed[group.id] }),
									style: { cursor: 'pointer', padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 6, fontSize: size(0.92), fontWeight: 600, opacity: 0.85, userSelect: 'none' },
								},
								h('span', { style: { width: 12, display: 'inline-block', transform: collapsed[group.id] ? 'rotate(-90deg)' : 'none', transition: 'transform .12s' } }, '▾'),
								h('span', null, group.label),
								h('span', { style: { ...MUTED, fontWeight: 400, fontSize: size(0.78) } }, String(group.files.length)),
							),
							collapsed[group.id]
								? null
								: group.files.map((file) =>
										h(
											'div',
											{
												key: file.path,
												onClick: () => openFile(file.path),
												title: file.rel + '（' + file.format + '）',
												style: {
													cursor: 'pointer',
													padding: '4px 12px 4px 30px',
													fontSize: size(0.86),
													background: pane === 'files' && path === file.path ? 'color-mix(in srgb, currentColor 11%, transparent)' : 'transparent',
													display: 'flex',
													gap: 6,
													alignItems: 'baseline',
												},
											},
											h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, file.name),
											h('span', { style: { ...MUTED, fontSize: size(0.72), marginLeft: 'auto' } }, file.inject === 'full' ? '注入' : file.inject === 'none' ? '不注入' : '归档'),
										),
									),
						),
					),
				),
				// 日志栏：一天一份文件，堆进树里没法翻，所以单独一栏（在确认区之上）
				h(
					'div',
					{
						onClick: () => setPane(pane === 'daily' ? 'files' : 'daily'),
						style: {
							...footBar({ gap: 6, padding: '0 12px' }),
							cursor: 'pointer',
							fontSize: size(0.88),
							fontWeight: 600,
							userSelect: 'none',
							background: pane === 'daily' ? 'color-mix(in srgb, currentColor 9%, transparent)' : 'transparent',
							borderLeft: '3px solid ' + (pane === 'daily' ? ACCENT : 'transparent'),
						},
					},
					h('span', null, '本地记忆-日志'),
					h('span', { style: { marginLeft: 'auto', ...MUTED, fontSize: size(0.74), fontWeight: 400 } }, dailyFiles.length === 0 ? '无' : String(dailyFiles.length) + ' 份'),
				),
				// 底部切换栏：和分组标题同一套视觉，点它是「切到确认区」，不是按一下按钮
				h(
					'div',
					{
						onClick: () => setPane(pane === 'pending' ? 'files' : 'pending'),
						style: {
							...footBar({ gap: 6, padding: '0 12px' }),
							cursor: 'pointer',
							fontSize: size(0.88),
							fontWeight: 600,
							userSelect: 'none',
							background: pane === 'pending' ? 'color-mix(in srgb, currentColor 9%, transparent)' : 'transparent',
							borderLeft: '3px solid ' + (pane === 'pending' ? ACCENT : 'transparent'),
						},
					},
					h('span', null, '注入记忆确认区'),
					pending.count > 0
						? h(
								'span',
								{ style: { marginLeft: 'auto', minWidth: 17, height: 17, borderRadius: 9, background: DANGER, color: '#fff', fontSize: size(0.7), display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '0 5px' } },
								String(pending.items || pending.count),
							)
						: null,
				),
			)

			/* ---------------- 右栏：内容 + 常驻底栏 ---------------- */

			let head
			let body
			let foot

			if (pane === 'daily') {
				const calMonthShown = calMonth === '' ? todayKey().slice(0, 7) : calMonth
				const navStyle = { width: 24, height: 24, borderRadius: 6, border: SOFT, background: 'transparent', color: 'inherit', cursor: 'pointer', fontFamily: 'inherit', fontSize: size(0.86), padding: 0 }
				const calendarMenu = !calOpen
					? null
					: h(
							'div',
							{
								style: {
									position: 'absolute',
									top: 'calc(100% + 6px)',
									right: 0,
									zIndex: 60,
									width: 236,
									boxSizing: 'border-box',
									padding: 10,
									borderRadius: 10,
									border: BORDER,
									background: 'color-mix(in srgb, Canvas 94%, CanvasText)',
									boxShadow: '0 12px 30px rgba(0, 0, 0, .22)',
									display: 'flex',
									flexDirection: 'column',
									gap: 6,
								},
							},
							h(
								'div',
								{ style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: size(0.82) } },
								h('button', { onClick: () => setCalMonth(shiftMonth(calMonthShown, -1)), title: '上个月', style: navStyle }, '‹'),
								h('span', { style: { flex: 1, textAlign: 'center', fontWeight: 600 } }, monthLabel(calMonthShown)),
								h('button', { onClick: () => setCalMonth(shiftMonth(calMonthShown, 1)), title: '下个月', style: navStyle }, '›'),
							),
							h(
								'div',
								{ style: { display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center', fontSize: size(0.72), ...MUTED } },
								WEEK_LABELS.map((label) => h('span', { key: label }, label)),
							),
							h(
								'div',
								{ style: { display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 } },
								monthGrid(calMonthShown).map((day, index) => {
									if (day === null) return h('span', { key: 'blank-' + String(index) })
									const row = dailyByDay[day]
									const has = row !== undefined
									const active = dailyRow !== undefined && dayOfFile(dailyRow) === day
									const today = day === todayKey()
									return h(
										'button',
										{
											key: day,
											disabled: !has,
											onClick: has ? () => pickDay(day) : undefined,
											title: has ? '看这天的日志' : '这天没有日志',
											style: {
												position: 'relative',
												height: 26,
												padding: 0,
												borderRadius: 6,
												border: '1px solid ' + (active ? ACCENT : 'transparent'),
												background: active ? 'color-mix(in srgb, ' + ACCENT + ' 18%, transparent)' : 'transparent',
												color: active ? ACCENT : 'inherit',
												fontFamily: 'inherit',
												fontSize: size(0.78),
												fontWeight: has ? 600 : 400,
												opacity: has ? 1 : 0.32,
												cursor: has ? 'pointer' : 'default',
											},
										},
										String(Number(day.slice(8, 10))),
										today ? h('span', { style: { position: 'absolute', left: '50%', bottom: 2, width: 3, height: 3, marginLeft: -2, borderRadius: 3, background: ACCENT } }) : null,
									)
								}),
							),
						)
				head = h(
					'div',
					{ style: { padding: '9px 18px', borderBottom: BORDER, display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, fontSize: size(0.86), minHeight: 36 } },
					h('span', { style: { fontWeight: 600 } }, '本地记忆-日志'),
					h('span', { style: { ...MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, dailyFiles.length === 0 ? '这个工作区还没有日志' : dailyRow === undefined ? '选一天看' : dailyRow.title + '（' + String(dailyIndex + 1) + ' / ' + String(dailyFiles.length) + '）'),
					dailyFiles.length === 0
						? null
						: h(
								'div',
								{ ref: calRef, style: { position: 'relative', marginLeft: 'auto' } },
								h(
									'button',
									{
										onClick: () => (calOpen ? setCalOpen(false) : openCalendar()),
										title: '点开日历，按日期挑日志',
										style: { ...INPUT, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 9px', fontSize: size(0.82), cursor: 'pointer' },
									},
									h('span', null, '日历'),
									h('span', { style: { ...MUTED, fontSize: size(0.7) } }, '▾'),
								),
								calendarMenu,
							),
				)
				body = h(
					'div',
					{ style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 22px' } },
					dailyFiles.length === 0
						? h('div', { style: { ...MUTED, fontSize: size(0.88), lineHeight: 1.7 } }, 'MEM/archive/daily 下还没有日志文件。')
						: dailyText === ''
							? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, dailyBusy ? '读取中…' : '选一天看')
							: renderStamped(dailyText, katex),
				)
				foot = h(
					'div',
					{ style: footBar({ padding: '0 18px' }) },
					h('button', { onClick: () => stepDaily(-1), disabled: dailyBusy || dailyIndex <= 0, style: buttonStyle(false, dailyBusy || dailyIndex <= 0) }, '‹ 前一天'),
					h('button', { onClick: () => stepDaily(1), disabled: dailyBusy || dailyIndex === -1 || dailyIndex >= dailyFiles.length - 1, style: buttonStyle(false, dailyBusy || dailyIndex === -1 || dailyIndex >= dailyFiles.length - 1) }, '后一天 ›'),
					h('button', { onClick: () => { const last = dailyFiles[dailyFiles.length - 1]; if (last !== undefined) openDaily(last.rel) }, disabled: dailyBusy || dailyFiles.length === 0, style: buttonStyle(false, dailyBusy || dailyFiles.length === 0) }, '最近一天'),
					h('span', { style: { marginLeft: 'auto', ...MUTED, fontSize: size(0.78) } }, dailyFiles.length === 0 ? '' : '共 ' + String(dailyFiles.length) + ' 份日志'),
				)
			} else if (pane === 'pending') {
				head = h(
					'div',
					{ style: { padding: '9px 18px', borderBottom: BORDER, display: 'flex', alignItems: 'baseline', gap: 10, flexShrink: 0, fontSize: size(0.86) } },
					h('span', { style: { fontWeight: 600 } }, '注入记忆确认区'),
					h('span', { ...MUTED }, pending.groups.length === 0 ? '没有待确认的内容' : pending.groups.length + ' 个文件 / ' + pending.items + ' 条待确认'),
				)
				body = h(
					'div',
					{ style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 18px' } },
					pending.groups.length === 0
						? h('div', { style: { ...MUTED, fontSize: size(0.88), lineHeight: 1.7 } }, '没有待确认的注入记忆。往注入轨（key / priorities / scenario / motivation / todo）里写东西时，内容会先落到这里等你确认。')
						: pending.groups.map((group) =>
								h(
									'div',
									{ key: group.file, style: { marginBottom: 18 } },
									h(
										'div',
										{ style: { display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 } },
										h('span', { style: { fontWeight: 600 } }, group.title),
										h('span', { style: { ...MUTED, fontSize: size(0.78) } }, group.rel + ' · ' + group.format + ' · ' + group.count + ' 条'),
									),
									h('textarea', {
										value: boxes[group.file] === undefined ? group.text : boxes[group.file],
										onChange: (event) => setBoxes({ ...boxes, [group.file]: event.target.value }),
										spellCheck: false,
										style: { width: '100%', minHeight: 132, resize: 'vertical', fontFamily: 'inherit', fontSize: size(0.88), lineHeight: 1.62, padding: 10, borderRadius: 8, border: BORDER, background: 'transparent', color: 'inherit' },
									}),
								),
							),
				)
				foot = h(
					'div',
					{ style: footBar({ padding: '0 18px' }) },
					h(
						'button',
						{ onClick: confirmAll, disabled: busy || pending.groups.length === 0, style: buttonStyle(true, busy || pending.groups.length === 0) },
						h(SAVE_ICON, null),
						h('span', null, '确认'),
					),
					h('button', { onClick: discardAll, disabled: busy || pending.groups.length === 0, style: buttonStyle(false, busy || pending.groups.length === 0) }, '丢弃'),
					note === '' ? null : h('span', { style: { ...MUTED, fontSize: size(0.8), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, note),
				)
			} else if (path === '') {
				head = h('div', { style: { padding: '9px 18px', borderBottom: BORDER, flexShrink: 0, fontSize: size(0.86), fontWeight: 600 } }, '记忆文件')
				body = h('div', { style: { flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', ...MUTED, fontSize: size(0.9) } }, '左侧选一个记忆文件')
				foot = h('div', { style: footBar({ padding: '0 18px' }) })
			} else {
				head = h(
					'div',
					{ style: { padding: '9px 18px', borderBottom: BORDER, display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, fontSize: size(0.86), minHeight: 36 } },
					h('span', { style: { fontWeight: 600 } }, path.split(/[\\/]/).pop()),
					h('span', { style: { ...MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, relOf(tree === null ? [] : tree.groups, path)),
				)
				body =
					mode === 'edit'
						? h('textarea', {
								value: draft,
								onChange: (event) => setDraft(event.target.value),
								spellCheck: false,
								style: { flex: 1, minHeight: 0, width: '100%', resize: 'none', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: size(0.88), lineHeight: 1.66, padding: '14px 18px', border: 'none', outline: 'none', background: 'transparent', color: 'inherit' },
							})
						: h(
							'div',
							{ style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 22px' } },
							// 时间戳写法按条目切开、时间戳提到条目上方；其他写法照旧整篇渲染
							formatOf(tree === null ? [] : tree.groups, path) === 'timestamp' ? renderStamped(text, katex) : renderBlocks(text, katex),
						)
				foot = h(
					'div',
					{ style: footBar({ padding: '0 18px' }) },
					mode === 'edit'
						? h('button', { onClick: save, disabled: busy, style: buttonStyle(true, busy) }, h(SAVE_ICON, null), h('span', null, '保存'))
						: h('button', { onClick: () => { setDraft(text); setMode('edit') }, disabled: busy, style: buttonStyle(false, busy) }, h(EDIT_ICON, null), h('span', null, '编辑')),
					mode === 'edit' ? h('button', { onClick: () => setMode('view'), disabled: busy, style: buttonStyle(false, busy) }, '取消') : null,
					mode === 'view' && text !== '' ? h('button', { onClick: normalize, disabled: busy, style: buttonStyle(false, busy) }, '规范化') : null,
					note === '' ? null : h('span', { style: { marginLeft: 'auto', color: /问题/.test(note) ? DANGER : WARN, fontSize: size(0.8), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, note),
				)
			}

			// 根节点必须自己定位（relative + z-index:1）：宿主会话视图里有两根横跨整列的
			// .wSkVaW_widthHandle（position:absolute; z-index:0; top:0; bottom:0; cursor:col-resize），
			// 静态布局的面板排在它们下面，点文件树/底栏/日历按钮都会被当成拖宽度吞掉。
			// 「轨迹」页没这毛病，因为它的根 .Y0dWHa_split 本来就是 position:relative。
			return h(
				'div',
				{
					ref: rootRef,
					style: { position: 'relative', zIndex: 1, display: 'flex', height: height === 0 ? '100%' : String(height) + 'px', minHeight: 0, overflow: 'hidden', fontSize: BASE, color: 'inherit' },
				},
				left,
				h(
					'div',
					{ style: { flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'hidden' } },
					error === '' ? null : h('div', { style: { padding: '6px 16px', color: DANGER, fontSize: size(0.82), borderBottom: BORDER, flexShrink: 0 } }, error),
					tree !== null && tree.problems !== undefined && tree.problems.length > 0
						? h('div', { style: { padding: '6px 16px', color: WARN, fontSize: size(0.8), borderBottom: BORDER, flexShrink: 0 } }, tree.problems.join('；'))
						: null,
					head,
					body,
					foot,
				),
			)
		}

		/* ------------------------------------------------------------------ */
		/* 待办面板（conversation.view「待办」）                                */
		/* ------------------------------------------------------------------ */

		const TODO_TRACK_LABEL = { life: '生活（全局）', work: '工作（全局）', project: '本项目', daily: '当天' }
		const TODO_QUAD = { '': '全部象限', q1: '重要且紧急', q2: '重要不紧急', q3: '紧急不重要', q4: '都不紧急' }

		function TodoPanel(props) {
			const sid = (props && props.sessionId) || ''
			sessionId = sid
			const [data, setData] = React.useState(null)
			const [track, setTrack] = React.useState('project')
			const [all, setAll] = React.useState(false)
			const [draft, setDraft] = React.useState('')
			const [quad, setQuad] = React.useState('')
			const [quadFilter, setQuadFilter] = React.useState('')
			const [busy, setBusy] = React.useState(false)
			const [error, setError] = React.useState('')
			const rootRef = React.useRef(null)
			const height = usePanelHeight(rootRef)

			const refresh = React.useCallback(() => {
				setError('')
				getJson('todo?track=&all=' + (all ? '1' : '0'))
					.then((info) => {
						if (!info.ok) {
							setError(info.error || '读取失败')
							return
						}
						setData(info)
					})
					.catch((e) => setError(String(e)))
			}, [all, sid])

			React.useEffect(() => {
				refresh()
			}, [refresh])

			const run = (body) => {
				setBusy(true)
				postJson('todo', body)
					.then((info) => {
						if (!info.ok) setError(info.error || '操作失败')
					})
					.catch((e) => setError(String(e)))
					.finally(() => {
						setBusy(false)
						refresh()
					})
			}

			const add = () => {
				const content = draft.trim()
				if (content === '') return
				setDraft('')
				run({ action: 'add', track, content, quadrant: quad })
			}

			const tracks = data === null || data.tracks === undefined ? [] : data.tracks
			const counts = {}
			for (const row of tracks) counts[row.id] = row.pending
			const pendingTotal = tracks.reduce((sum, row) => sum + row.pending, 0)
			const items = (data === null || data.items === undefined ? [] : data.items)
				.filter((item) => item.track === track)
				.filter((item) => quadFilter === '' || item.quadrant === quadFilter)

			const left = h(
				'div',
				{ style: { width: 176, minWidth: 150, borderRight: BORDER, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' } },
				h(
					'div',
					{ style: { padding: '9px 12px', borderBottom: BORDER, flexShrink: 0 } },
					h('div', { style: { fontWeight: 600 } }, '待办'),
					h('div', { style: { ...MUTED, fontSize: size(0.72), marginTop: 2 } }, data === null ? '读取中…' : '未完成 ' + pendingTotal + ' 条'),
				),
				h(
					'div',
					{ style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 0' } },
					Object.keys(TODO_TRACK_LABEL).map((key) =>
						h(
							'div',
							{
								key,
								onClick: () => setTrack(key),
								style: {
									cursor: 'pointer',
									padding: '7px 12px',
									display: 'flex',
									alignItems: 'center',
									gap: 6,
									fontSize: size(0.9),
									background: track === key ? 'color-mix(in srgb, currentColor 10%, transparent)' : 'transparent',
									borderLeft: '3px solid ' + (track === key ? ACCENT : 'transparent'),
								},
							},
							h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, TODO_TRACK_LABEL[key]),
							h('span', { style: { ...MUTED, fontSize: size(0.74) } }, String(counts[key] || 0)),
						),
					),
				),
				h('div', { style: { borderTop: SOFT, margin: '6px 0 0', padding: '6px 12px 2px', ...MUTED, fontSize: size(0.74) } }, '四象限'),
				Object.keys(TODO_QUAD).map((key) =>
					h('div', { key: 'quad' + key, onClick: () => setQuadFilter(key), style: { cursor: 'pointer', padding: '5px 12px', fontSize: size(0.84), borderLeft: '3px solid ' + (quadFilter === key ? ACCENT : 'transparent'), opacity: quadFilter === key ? 1 : 0.75 } }, TODO_QUAD[key]),
				),
				h(
					'div',
					{ style: footBar({ gap: 6, padding: '0 12px' }) },
					h(
						'label',
						{ style: { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: size(0.82) }, onClick: () => setAll(!all) },
						h('input', { type: 'checkbox', checked: all, onChange: () => setAll(!all) }),
						h('span', null, '显示已完成'),
					),
				),
			)

			const right = h(
				'div',
				{ style: { flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'hidden' } },
				h(
					'div',
					{ style: { padding: '9px 18px', borderBottom: BORDER, display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, fontSize: size(0.86), minHeight: 36 } },
					h('span', { style: { fontWeight: 600 } }, TODO_TRACK_LABEL[track]),
					h('span', { ...MUTED }, items.length === 0 ? '暂无条目' : items.length + ' 条'),
					h(
						'button',
						{ onClick: () => { setBusy(true); postJson('todo', { action: 'clear', track }).then(() => { setBusy(false); refresh() }) }, disabled: busy, style: { marginLeft: 'auto', cursor: 'pointer', border: SOFT, background: 'transparent', color: 'inherit', borderRadius: 6, padding: '2px 8px', fontSize: size(0.8) } },
						'清掉已完成',
					),
				),
				error === '' ? null : h('div', { style: { padding: '6px 16px', color: DANGER, fontSize: size(0.82), borderBottom: BORDER, flexShrink: 0 } }, error),
				h(
					'div',
					{ style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 18px' } },
					items.length === 0
						? h('div', { style: { ...MUTED, fontSize: size(0.88), padding: '14px 0', lineHeight: 1.7 } }, '这一轨没有待办。在下面输入一句就能加一条——清单不进系统提示，要用时我调 dtodo 查。')
						: items.map((item) =>
							h(
								'div',
								{ key: item.track + item.id, style: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 0', borderBottom: SOFT } },
								h('input', { type: 'checkbox', checked: item.status === 'done', disabled: busy, onChange: () => run({ action: item.status === 'done' ? 'undo' : 'done', id: item.id }), style: { marginTop: 3 } }),
								h(
									'div',
									{ style: { flex: 1, minWidth: 0 } },
									h('div', { style: { fontSize: size(0.92), lineHeight: 1.55, overflowWrap: 'anywhere', textDecoration: item.status === 'done' ? 'line-through' : 'none', opacity: item.status === 'done' ? 0.55 : 1 } }, item.content),
									h('div', { style: { ...MUTED, fontSize: size(0.74), marginTop: 2 } }, [item.id, item.quadrant === undefined || item.quadrant === '' ? '' : TODO_QUAD[item.quadrant], item.due === '' ? '' : 'due ' + item.due, item.overdue === true ? '已过期' : '', item.cat === '' ? '' : '#' + item.cat].filter((part) => part !== '').join(' · ')),
								),
								h('button', { onClick: () => run({ action: 'remove', id: item.id }), disabled: busy, title: '删除', style: { cursor: 'pointer', border: 'none', background: 'transparent', color: 'inherit', opacity: 0.5, fontSize: size(1.1), lineHeight: 1, padding: '0 2px' } }, '×'),
							),
						),
				),
				h(
					'div',
					{ style: footBar({ gap: 8, padding: '0 18px' }) },
					h('input', {
						value: draft,
						onChange: (event) => setDraft(event.target.value),
						onKeyDown: (event) => {
							if (event.key === 'Enter') add()
						},
						placeholder: '加一条待办，回车提交',
						spellCheck: false,
						style: { flex: 1, minWidth: 0, border: SOFT, borderRadius: 8, background: 'transparent', color: 'inherit', padding: '6px 10px', fontSize: size(0.9), outline: 'none' },
					}),
					h(
						'select',
						{ value: quad, onChange: (event) => setQuad(event.target.value), style: { border: SOFT, borderRadius: 8, background: 'transparent', color: 'inherit', padding: '5px 6px', fontSize: size(0.82), outline: 'none' } },
						Object.keys(TODO_QUAD).map((key) => h('option', { key: 'opt' + key, value: key }, TODO_QUAD[key])),
					),
					h('button', { onClick: add, disabled: busy || draft.trim() === '', style: buttonStyle(true, busy || draft.trim() === '') }, '添加'),
				),
			)

			// 同记忆面板：根节点自己定位，否则会被会话视图那两根宽度把手压住、点击被吞
			return h(
				'div',
				{ ref: rootRef, style: { position: 'relative', zIndex: 1, display: 'flex', height: height === 0 ? '100%' : String(height) + 'px', minHeight: 0, overflow: 'hidden', fontSize: BASE, color: 'inherit' } },
				left,
				right,
			)
		}

		function buttonStyle(primary, busy) {
			return {
				cursor: 'pointer',
				border: primary ? '1px solid ' + ACCENT : SOFT,
				background: primary ? 'color-mix(in srgb, ' + ACCENT + ' 16%, transparent)' : 'transparent',
				color: 'inherit',
				borderRadius: 8,
				padding: '7px 18px',
				fontSize: size(0.9),
				display: 'inline-flex',
				alignItems: 'center',
				gap: 7,
				opacity: busy ? 0.5 : 1,
			}
		}

		/* 输入框座位：DSH 给它的稳定标记是 data-composer-seat（类名是哈希的，不能依赖）。 */
		function findComposer(el) {
			let node = el === null || el === undefined ? null : el.parentElement
			for (let depth = 0; depth < 6 && node !== null && node !== undefined; depth += 1) {
				if (typeof node.querySelector === 'function') {
					const seat = node.querySelector('[data-composer-seat]')
					if (seat !== null && seat !== undefined) return seat
				}
				node = node.parentElement
			}
			return null
		}

		/* 时间戳写法：条目之间用单独一行 § 分隔，条目开头是 [时间戳]。 */
		function splitStamped(text) {
			const raw = text === undefined || text === null ? '' : String(text)
			const blocks = []
			let current = []
			const push = () => {
				const body = current.join('\n').trim()
				current = []
				if (body !== '') blocks.push(body)
			}
			for (const line of raw.split(/\r?\n/)) {
				if (line.trim() === '§') push()
				else current.push(line)
			}
			push()
			const out = []
			for (let index = 0; index < blocks.length; index += 1) {
				let body = blocks[index]
				// 写法声明行是给程序看的，不进正文（编辑模式仍然能看到原文）
				if (index === 0) body = body.replace(/^<!--\s*dsh-memory-format:[^>]*-->\s*/, '').trim()
				if (body === '') continue
				const matched = /^\[([^\]\n]+)\]\s*/.exec(body)
				out.push(matched === null ? { stamp: '', body } : { stamp: matched[1].trim(), body: body.slice(matched[0].length).trim() })
			}
			return out
		}

		const STAMP_STYLE = {
			fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
			fontSize: 'calc(' + BASE + ' * 0.74)',
			opacity: 0.58,
			letterSpacing: '0.02em',
			marginBottom: 3,
			whiteSpace: 'nowrap',
		}

		function renderStamped(text, katex) {
			const entries = splitStamped(text)
			if (entries.length === 0) return renderBlocks(text, katex)
			return entries.map((entry, index) =>
				h(
					'div',
					{ key: 'stamped' + index, style: { marginBottom: index === entries.length - 1 ? 0 : 20 } },
					entry.stamp === '' ? null : h('div', { style: STAMP_STYLE }, entry.stamp),
					h('div', { style: { borderLeft: '2px solid color-mix(in srgb, currentColor 18%, transparent)', paddingLeft: 14, minWidth: 0 } }, renderBlocks(entry.body, katex)),
				),
			)
		}

		function formatOf(groups, file) {
			for (const group of groups) {
				for (const row of group.files) {
					if (row.path === file) return row.format
				}
			}
			return ''
		}

		function relOf(groups, file) {
			for (const group of groups) {
				for (const row of group.files) {
					if (row.path === file) return row.rel + ' · ' + row.format + ' · ' + (row.inject === 'full' ? '注入全文' : '只注入名字')
				}
			}
			return ''
		}

		/* ------------------------------------------------------------------ */
		/* 设置分区「DSH记忆」                                                 */
		/* ------------------------------------------------------------------ */

		function SettingsMemory() {
			const [data, setData] = React.useState(null)
			const [error, setError] = React.useState('')
			const [stamp, setStamp] = React.useState('')

			const refresh = React.useCallback(() => {
				setError('')
				getJson('settings')
					.then((info) => {
						if (!info.ok) {
							setError(info.error || '读取失败')
							return
						}
						setData(info)
						setStamp(new Date().toLocaleTimeString())
					})
					.catch((e) => setError(String(e)))
			}, [])

			React.useEffect(() => {
				refresh()
			}, [refresh])

			if (error !== '') return h('div', { style: { color: DANGER, fontSize: size(0.9) } }, error)
			if (data === null) return h('div', { style: { ...MUTED, fontSize: size(0.9) } }, '读取中…')

			const caps = data.caps || {}
			const counts = data.counts || {}
			const files = Array.isArray(data.files) ? data.files : []

			return h(
				'div',
				{ style: { display: 'flex', flexDirection: 'column', gap: 12, fontSize: size(0.92) } },
				h(
					'div',
					{ style: { display: 'flex', alignItems: 'center', gap: 10 } },
					h('div', { style: { ...MUTED } }, 'DSH 启动时扫描将被注入的记忆文件；这里列出它们和各自的书寫方式。新增文件放进 MEM/ 根或 global_mem/ 根，按「刷新」即可生效。'),
					h(
						'button',
						{ onClick: refresh, style: { marginLeft: 'auto', cursor: 'pointer', border: SOFT, background: 'transparent', color: 'inherit', borderRadius: 8, padding: '6px 14px', whiteSpace: 'nowrap' } },
						'刷新',
					),
				),
				h(
					'div',
					{ style: { ...MUTED, fontSize: size(0.84) } },
					'上限：注入 ' + (counts.injected || 0) + '/' + (caps.injected || 0) + '（本项目 + 全局），归档 ' + (counts.archive || 0) + '/' + (caps.archive || 0) + (stamp === '' ? '' : ' · 更新于 ' + stamp),
				),
				data.problems !== undefined && data.problems.length > 0 ? h('div', { style: { color: WARN, fontSize: size(0.86) } }, data.problems.join('；')) : null,
				h(
					'div',
					{ style: { display: 'flex', flexDirection: 'column', gap: 6 } },
					files.length === 0
						? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, '还没有可注入的记忆文件。')
						: files.map((row) =>
								h(
									'div',
									{ key: row.rel, style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', border: SOFT, borderRadius: 8 } },
									h('span', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: size(0.86) } }, row.rel),
									h('span', { style: { ...MUTED, fontSize: size(0.82) } }, row.title),
									h('span', { style: { marginLeft: 'auto', fontSize: size(0.8), padding: '1px 8px', borderRadius: 999, border: SOFT, opacity: 0.9 } }, row.label),
									h('span', { style: { ...MUTED, fontSize: size(0.8), width: 78, textAlign: 'right' } }, row.inject === 'full' ? '注入全文' : '只注入名字'),
								),
							),
				),
			)
		}

		/* ------------------------------------------------------------------ */
		/* 设置分区内页：技能 / 通知 / 模型 / 同步                              */
		/* ------------------------------------------------------------------ */

		const BTN = { cursor: 'pointer', border: SOFT, background: 'transparent', color: 'inherit', borderRadius: 8, padding: '4px 12px', fontSize: size(0.86), whiteSpace: 'nowrap' }
		const BTN_ON = { ...BTN, border: '1px solid ' + ACCENT, color: ACCENT }
		const INPUT = { boxSizing: 'border-box', border: SOFT, background: 'transparent', color: 'inherit', borderRadius: 8, padding: '6px 10px', fontSize: size(0.88), fontFamily: 'inherit' }

		// 一个端点 = 一份数据：挂载即取，动作之后 reload
		function useEndpoint(name) {
			const [data, setData] = React.useState(null)
			const [error, setError] = React.useState('')
			const [loading, setLoading] = React.useState(true)
			const load = React.useCallback(() => {
				setLoading(true)
				getJson(name)
					.then((info) => {
						setData(info)
						setError(info !== null && info !== undefined && info.ok === false ? String(info.error || info.message || '读取失败') : '')
						setLoading(false)
					})
					.catch((e) => {
						setData(null)
						setError(String(e))
						setLoading(false)
					})
			}, [name])
			React.useEffect(() => {
				load()
			}, [load])
			return { data, error, loading, reload: load }
		}

		function PageShell(props) {
			return h(
				'div',
				{ style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: size(0.92) } },
				h(
					'div',
					{ style: { display: 'flex', alignItems: 'center', gap: 10 } },
					h('div', { style: { ...MUTED, fontSize: size(0.86) } }, props.hint === undefined ? '' : props.hint),
					h('button', { onClick: props.onRefresh, style: { marginLeft: 'auto', ...BTN } }, '刷新'),
				),
				props.error === '' ? null : h('div', { style: { color: DANGER, fontSize: size(0.86) } }, props.error),
				props.note === '' ? null : h('div', { style: { color: WARN, fontSize: size(0.86) } }, props.note),
				props.children,
			)
		}

		const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

		function SkillEditor(props) {
			const [name, setName] = React.useState(props.value.name)
			const [description, setDescription] = React.useState(props.value.description)
			const [body, setBody] = React.useState(props.value.body)
			const readOnlyName = props.value.mode === 'edit'
			return h(
				'div',
				{ style: { display: 'flex', flexDirection: 'column', gap: 8, border: BORDER, borderRadius: 10, padding: 12 } },
				h('div', { style: { display: 'flex', gap: 8 } },
					h('input', { value: name, readOnly: readOnlyName, placeholder: '技能名（kebab-case，如 pdf-tools）', onChange: (e) => setName(e.target.value), style: { ...INPUT, flex: '0 0 220px', opacity: readOnlyName ? 0.6 : 1 } }),
					h('input', { value: description, placeholder: '一句话说明什么时候用这个技能', onChange: (e) => setDescription(e.target.value), style: { ...INPUT, flex: '1 1 auto' } }),
				),
				h('textarea', { value: body, rows: 10, placeholder: '技能正文（Markdown，不含首部 ---）', onChange: (e) => setBody(e.target.value), style: { ...INPUT, resize: 'vertical', lineHeight: 1.55 } }),
				h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
					h('button', { onClick: props.onCancel, style: BTN }, '取消'),
					h('button', { onClick: () => props.onSave({ action: props.value.mode === 'edit' ? 'update' : 'create', name: name, description: description, body: body }), style: BTN_ON }, props.value.mode === 'edit' ? '保存技能' : '创建技能'),
				),
			)
		}

		function SkillsPage() {
			const feed = useEndpoint('skills')
			const [editor, setEditor] = React.useState(null)
			const [note, setNote] = React.useState('')

			const act = (body) => {
				setNote('')
				postJson('skills', body)
					.then((info) => {
						setNote(String(info.message || info.error || ''))
						feed.reload()
					})
					.catch((e) => setNote(String(e)))
			}

			const openEdit = (name) => {
				postJson('skills', { action: 'read', name })
					.then((info) => {
						if (info.ok !== true) {
							setNote(String(info.error || '读取失败'))
							return
						}
						const text = String(info.text === undefined ? '' : info.text)
						const head = FM_RE.exec(text)
						let description = ''
						if (head !== null) {
							for (const line of head[1].split(/\r?\n/)) {
								const at = line.indexOf(':')
								if (at > 0 && line.slice(0, at).trim() === 'description') description = line.slice(at + 1).trim()
							}
						}
						setEditor({ mode: 'edit', name: name, description: description, body: head === null ? text : text.slice(head[0].length).replace(/^\s+/, '') })
					})
					.catch((e) => setNote(String(e)))
			}

			const data = feed.data === null ? {} : feed.data
			const skills = Array.isArray(data.skills) ? data.skills : []
			const suggestions = Array.isArray(data.suggestions) ? data.suggestions : []

			return h(
				PageShell,
				{ hint: '技能存在 <工作区>/.dsh/skills/ 下，宿主下一次发现就能加载；建议要你批准才写文件。', error: feed.error, note: note, onRefresh: feed.reload },
				h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
					h('div', { style: { ...MUTED, fontSize: size(0.86) } }, '已有 ' + skills.length + ' 个技能' + (suggestions.length === 0 ? '' : '，待批建议 ' + suggestions.length + ' 条')),
					h('button', { onClick: () => setEditor({ mode: 'create', name: '', description: '', body: '' }), style: { marginLeft: 'auto', ...BTN_ON } }, '新建技能'),
				),
				editor === null ? null : h(SkillEditor, { key: editor.mode + editor.name, value: editor, onCancel: () => setEditor(null), onSave: (body) => { setEditor(null); act(body) } }),
				skills.length === 0
					? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, '还没有技能。')
					: h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
							skills.map((row) =>
								h('div', { key: row.name, style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', border: SOFT, borderRadius: 8 } },
									h('span', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: size(0.86) } }, row.name),
									h('span', { style: { ...MUTED, fontSize: size(0.84), flex: '1 1 auto' } }, row.description === '' ? '（无描述）' : row.description),
									h('button', { onClick: () => openEdit(row.name), style: BTN }, '编辑'),
									h('button', { onClick: () => act({ action: 'delete', name: row.name }), style: { ...BTN, color: DANGER } }, '删除'),
								),
							),
						),
				h('div', { style: { ...MUTED, fontSize: size(0.84), marginTop: 6 } }, '待批建议（agent 自荐的技能）'),
				suggestions.length === 0
					? h('div', { style: { ...MUTED, fontSize: size(0.86) } }, '没有待批建议。')
					: h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
							suggestions.map((row) =>
								h('div', { key: row.id, style: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', border: SOFT, borderRadius: 8 } },
									h('span', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: size(0.84) } }, row.name),
									h('span', { style: { ...MUTED, fontSize: size(0.84), flex: '1 1 auto' } }, row.description + (row.reason === '' || row.reason === undefined ? '' : '（理由：' + row.reason + '）')),
									h('button', { onClick: () => act({ action: 'approve', id: row.id }), style: BTN_ON }, '批准'),
									h('button', { onClick: () => act({ action: 'reject', id: row.id }), style: BTN }, '拒绝'),
								),
							),
						),
			)
		}

		function attachmentUrl(notifyId, attId) {
			return API + 'notify/file?id=' + encodeURIComponent(notifyId) + '&att=' + encodeURIComponent(attId)
		}

		function attNode(notifyId, att) {
			const url = attachmentUrl(notifyId, att.id)
			const image = String(att.mime === undefined ? '' : att.mime).indexOf('image/') === 0
			if (image) {
				return h('a', { key: att.id, href: url, target: '_blank', rel: 'noreferrer', style: { display: 'block' } },
					h('img', { src: url, alt: att.name, style: { maxHeight: 180, maxWidth: '100%', borderRadius: 8, display: 'block', border: SOFT } }),
				)
			}
			return h('a', { key: att.id, href: url, target: '_blank', rel: 'noreferrer', style: { fontSize: size(0.84), padding: '2px 8px', borderRadius: 8, border: SOFT, color: 'inherit' } },
				att.name + '（' + Math.max(1, Math.round((att.bytes === undefined ? 0 : att.bytes) / 1024)) + ' KB）',
			)
		}

		function NotifyPage() {
			const feed = useEndpoint('notify')
			const [open, setOpen] = React.useState('')
			const act = (body) => postJson('notify', body).then(() => feed.reload()).catch(() => {})
			const data = feed.data === null ? {} : feed.data
			const items = Array.isArray(data.items) ? data.items : []
			return h(
				PageShell,
				{ hint: '站内通知：agent 用 de_notify / de_channel_send 发到这里的 web 渠道。', error: feed.error, note: '', onRefresh: feed.reload },
				h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
					h('div', { style: { ...MUTED, fontSize: size(0.86) } }, '未读 ' + (data.unread === undefined ? 0 : data.unread) + ' / 共 ' + (data.total === undefined ? 0 : data.total) + ' 条'),
					h('button', { onClick: () => act({ action: 'read-all' }), style: { marginLeft: 'auto', ...BTN } }, '全部已读'),
					h('button', { onClick: () => act({ action: 'clear' }), style: { ...BTN, color: DANGER } }, '清空'),
				),
				items.length === 0
					? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, '还没有通知。')
					: h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
							items.map((row) =>
								h('div', { key: row.id, style: { border: SOFT, borderRadius: 8, padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: 4 } },
									h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
										h('span', { style: { fontWeight: row.read === true ? 400 : 600, fontSize: size(0.88), cursor: 'pointer' }, onClick: () => setOpen(open === row.id ? '' : row.id) }, row.subject === '' ? '（无主题）' : row.subject),
										h('span', { style: { ...MUTED, fontSize: size(0.8) } }, new Date(row.createdAt).toLocaleString()),
										h('span', { style: { marginLeft: 'auto', ...MUTED, fontSize: size(0.8) } }, (row.semantic === 'direct' ? '直发' : '通知') + (Array.isArray(row.attachments) && row.attachments.length > 0 ? ' 📎' + row.attachments.length : '')),
										row.read === true ? null : h('button', { onClick: () => act({ action: 'read', id: row.id }), style: BTN }, '已读'),
										h('button', { onClick: () => act({ action: 'remove', id: row.id }), style: { ...BTN, color: DANGER } }, '删除'),
									),
									open === row.id
										? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, borderTop: SOFT, paddingTop: 6 } },
												h('div', { style: { whiteSpace: 'pre-wrap', fontSize: size(0.88), lineHeight: 1.6 } }, row.content === '' ? '（无正文）' : row.content),
												Array.isArray(row.attachments) && row.attachments.length > 0
													? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' } }, row.attachments.map((att) => attNode(row.id, att)))
													: null,
											)
										: null,
								),
							),
						),
			)
		}

		function ModelsPage() {
			const feed = useEndpoint('models')
			const data = feed.data === null ? {} : feed.data
			const providers = Array.isArray(data.providers) ? data.providers : []
			return h(
				PageShell,
				{ hint: '只读：宿主 llm 服务报什么就显示什么。要换模型去 DSH 设置页。', error: feed.error, note: feed.error === '' && data.message !== undefined ? String(data.message).split(String.fromCharCode(10))[0] : '', onRefresh: feed.reload },
				providers.length === 0
					? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, '没有读到模型清单。')
					: h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
							providers.map((group) =>
								h('div', { key: group.id, style: { display: 'flex', flexDirection: 'column', gap: 6, border: SOFT, borderRadius: 10, padding: 10 } },
									h('div', { style: { fontSize: size(0.88) } }, group.name + '（' + group.id + '）'),
									group.models.length === 0
										? h('div', { style: { ...MUTED, fontSize: size(0.84) } }, '无可用模型')
										: h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
												group.models.map((model) =>
													h('span', { key: model.id, title: model.description, style: { fontSize: size(0.84), padding: '2px 10px', borderRadius: 999, border: SOFT } },
														model.name + (model.supportsImage === true ? ' 🖼' : ''),
													),
												),
											),
								),
							),
						),
			)
		}

		function SyncPage() {
			const feed = useEndpoint('sync')
			const [message, setMessage] = React.useState('')
			const [push, setPush] = React.useState(false)
			const [note, setNote] = React.useState('')
			const data = feed.data === null ? {} : feed.data
			const files = Array.isArray(data.files) ? data.files : []
			const remotes = Array.isArray(data.remotes) ? data.remotes : []
			const act = () => {
				setNote('')
				postJson('sync', { action: 'commit', message: message, push: push })
					.then((info) => {
						setNote(String(info.message || ''))
						feed.reload()
					})
					.catch((e) => setNote(String(e)))
			}
			const changed = files.map((row) => row.path.replace(/^MEM\//, '')).join('、')
			const rows = [
				h('div', { key: 'branch', style: { fontSize: size(0.88) } }, '分支 ' + String(data.branch || '') + (remotes.length === 0 ? '｜没有远端' : '｜远端 ' + remotes.map((row) => row.name).join('、'))),
				h('div', { key: 'upstream', style: { ...MUTED, fontSize: size(0.84) } }, data.upstream === true ? '领先 ' + data.ahead + ' / 落后 ' + data.behind : '没有上游分支（先 git push -u）'),
				h('div', { key: 'last', style: { ...MUTED, fontSize: size(0.84) } }, '最后一次提交：' + String(data.lastCommit || '（无）')),
				h('div', { key: 'files', style: { fontSize: size(0.86) } }, 'MEM/ 改动 ' + files.length + ' 个' + (files.length === 0 ? '' : '：' + changed + (files.length > 8 ? ' …' : ''))),
			]
			const statusBox = data.isRepo === true
				? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, border: SOFT, borderRadius: 10, padding: 10 } }, rows)
				: null
			const commitBar = h(
				'div',
				{ style: { display: 'flex', gap: 8, alignItems: 'center' } },
				h('input', { value: message, placeholder: '提交说明（空=记忆更新）', onChange: (e) => setMessage(e.target.value), style: { ...INPUT, flex: '1 1 auto' } }),
				h(
					'label',
					{ style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: size(0.86), cursor: 'pointer' } },
					h('input', { type: 'checkbox', checked: push, onChange: (e) => setPush(e.target.checked) }),
					'顺便推送',
				),
				h('button', { onClick: act, style: BTN_ON }, '提交'),
			)
			// 条目级同步：导出/合并（按 [id:xxxxxxxx] 认同一条，和 git 那张表分开）
			const doExport = () => {
				setNote('')
				postJson('sync', { action: 'export', write: false })
					.then((info) => {
						if (!info.ok || info.doc === undefined) {
							setNote(String(info.message || '导出失败'))
							return
						}
						const blob = new Blob([JSON.stringify(info.doc, null, 2)], { type: 'application/json' })
						const link = document.createElement('a')
						link.href = URL.createObjectURL(blob)
						link.download = 'memory-sync-' + new Date().toISOString().slice(0, 10) + '.json'
						link.click()
						URL.revokeObjectURL(link.href)
						setNote(String(info.message || '已导出'))
					})
					.catch((e) => setNote(String(e)))
			}
			const doMerge = (event) => {
				const file = event.target.files === null ? undefined : event.target.files[0]
				if (file === undefined) return
				setNote('')
				file.text()
					.then((text) => {
						let doc
						try {
							doc = JSON.parse(text)
						} catch (error) {
							setNote('这个文件不是 JSON')
							return
						}
						return postJson('sync', { action: 'merge', doc }).then((info) => {
							setNote(String(info.message || ''))
							feed.reload()
						})
					})
					.catch((e) => setNote(String(e)))
					.finally(() => {
						event.target.value = ''
					})
			}
			const exportBar = h(
				'div',
				{ style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', border: SOFT, borderRadius: 10, padding: 10 } },
				h('div', { style: { ...MUTED, fontSize: size(0.84), flex: '1 1 240px', lineHeight: 1.6 } }, '条目级同步：导出成一份 JSON（每条带 [id:xxxxxxxx]），在另一台机器上导入合并——同一条按 id 认，冲突留本地那份并列出来。这份不用 git 也能走。'),
				h('button', { onClick: doExport, style: BTN }, '导出（下载 JSON）'),
				h('label', { style: { ...BTN, display: 'inline-flex', alignItems: 'center', gap: 6 } }, '导入合并', h('input', { type: 'file', accept: '.json,application/json', onChange: doMerge, style: { display: 'none' } })),
			)
			return h(
				PageShell,
				{ hint: '记忆同步：git 那边只提交/推送 MEM/；条目级那边按 id 导出与合并。', error: feed.error, note: note === '' ? String(data.message || '') : note, onRefresh: feed.reload },
				statusBox,
				commitBar,
				exportBar,
			)
		}

		function BookmarksPage() {
			const feed = useEndpoint('bookmarks')
			const [draft, setDraft] = React.useState('')
			const [note, setNote] = React.useState('')
			const [open, setOpen] = React.useState('')
			const act = (body) => {
				setNote('')
				postJson('bookmarks', body)
					.then((info) => {
						setNote(String(info.message || info.error || ''))
						feed.reload()
					})
					.catch((e) => setNote(String(e)))
			}
			const data = feed.data === null ? {} : feed.data
			const items = Array.isArray(data.items) ? data.items : []
			const add = () => {
				const text = draft.trim()
				if (text === '') return
				setDraft('')
				act({ action: 'add', note: text })
			}
			return h(
				PageShell,
				{ hint: '书签：给某一轮打点（agent 用 dbookmark 加，也可以在这里手写一条）。', error: feed.error, note: note, onRefresh: feed.reload },
				h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
					h('input', { value: draft, placeholder: '写一句备注，回车加书签', onChange: (e) => setDraft(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter') add() }, style: { ...INPUT, flex: '1 1 auto' } }),
					h('button', { onClick: add, style: BTN_ON }, '加书签'),
				),
				items.length === 0
					? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, '还没有书签。')
					: h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
							items.map((row) =>
								h('div', { key: row.id, style: { border: SOFT, borderRadius: 8, padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: 4 } },
									h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
										h('span', { style: { fontSize: size(0.88), cursor: row.excerpt === '' ? 'default' : 'pointer' }, onClick: () => setOpen(open === row.id ? '' : row.id) }, row.note === '' ? '（无备注）' : row.note),
										h('span', { style: { ...MUTED, fontSize: size(0.78) } }, String(row.at === undefined ? '' : row.at).slice(0, 16).replace('T', ' ')),
										h('span', { style: { marginLeft: 'auto', ...MUTED, fontSize: size(0.78) } }, row.sessionId === '' ? '' : row.sessionId.slice(0, 8)),
										h('button', { onClick: () => act({ action: 'remove', id: row.id }), style: { ...BTN, color: DANGER } }, '删除'),
									),
									open === row.id && row.excerpt !== '' ? h('div', { style: { whiteSpace: 'pre-wrap', fontSize: size(0.86), lineHeight: 1.6, borderTop: SOFT, paddingTop: 6 } }, row.excerpt) : null,
								),
							),
						),
			)
		}

		function boardViewBox(nodes) {
			if (nodes.length === 0) return '0 0 400 200'
			let maxX = 0
			let maxY = 0
			for (const node of nodes) {
				if (node.x > maxX) maxX = node.x
				if (node.y > maxY) maxY = node.y
			}
			return '-20 -20 ' + String(maxX + 200) + ' ' + String(maxY + 120)
		}

		function CanvasPage() {
			const feed = useEndpoint('canvas')
			const [picked, setPicked] = React.useState('')
			const [note, setNote] = React.useState('')
			const [view, setView] = React.useState('manual')
			const data = feed.data === null ? {} : feed.data
			const boards = Array.isArray(data.boards) ? data.boards : []
			const board = boards.find((row) => row.id === picked) ?? boards[0]
			const nodes = board === undefined ? [] : board.nodes
			const edges = board === undefined ? [] : board.edges
			// 两种视图：manual=按 dcanvas 存的坐标画；tree=按连线分层重排（简版全景，P6-2）
			const tree = board === undefined || board.tree === undefined ? undefined : board.tree
			const shown = view === 'tree' && tree !== undefined ? tree.nodes : nodes
			const byId = new Map(shown.map((node) => [node.id, node]))
			const act = (body) => {
				setNote('')
				postJson('canvas', body)
					.then((info) => {
						setNote(String(info.message || info.error || ''))
						feed.reload()
					})
					.catch((e) => setNote(String(e)))
			}
			const arrowId = 'canvas-arrow-' + (board === undefined ? 'none' : board.id)
			return h(
				PageShell,
				{ hint: '画板：agent 用 dcanvas 写节点与连线。可以按存的坐标看，也可以切「简版全景」按连线分层看。', error: feed.error, note: note, onRefresh: feed.reload },
				boards.length === 0
					? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, '还没有画板。让 agent 用 dcanvas upsert 建一块。')
					: h('div', { style: { display: 'flex', gap: 12, alignItems: 'flex-start' } },
							h('div', { style: { width: 180, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 4 } },
								boards.map((row) =>
									h('div', { key: row.id, onClick: () => setPicked(row.id), style: { cursor: 'pointer', padding: '6px 10px', borderRadius: 8, fontSize: size(0.86), border: SOFT, background: (board !== undefined && board.id === row.id) ? 'color-mix(in srgb, currentColor 8%, transparent)' : 'transparent' } },
										row.title + '（' + row.nodes.length + '）',
									),
								),
							),
							h('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 } },
								h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
									h('span', { style: { fontWeight: 600, fontSize: size(0.9) } }, board === undefined ? '' : board.title),
									h('span', { style: { ...MUTED, fontSize: size(0.8) } }, nodes.length + ' 个节点 / ' + edges.length + ' 条连线' + (view === 'tree' ? '｜按连线分层' : '｜按存的坐标')),
									board === undefined ? null : h('button', { onClick: () => setView(view === 'tree' ? 'manual' : 'tree'), style: { marginLeft: 'auto', ...BTN } }, view === 'tree' ? '按坐标看' : '简版全景'),
									board === undefined ? null : h('button', { onClick: () => act({ action: 'remove', id: board.id }), style: { ...BTN, color: DANGER } }, '删掉这块'),
								),
								h('div', { style: { border: SOFT, borderRadius: 10, overflow: 'hidden', background: PANEL_BG } },
									h('svg', { viewBox: boardViewBox(shown), width: '100%', height: 340, style: { display: 'block' } },
										h('defs', null,
											h('marker', { id: arrowId, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' },
												h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: 'currentColor', opacity: 0.45 }),
											),
										),
										edges.map((edge, index) => {
											const from = byId.get(edge.from)
											const to = byId.get(edge.to)
											if (from === undefined || to === undefined) return null
											return h('line', { key: 'e' + index, x1: from.x + 70, y1: from.y + 26, x2: to.x + 70, y2: to.y + 26, stroke: 'currentColor', strokeOpacity: 0.3, strokeWidth: 1.5, markerEnd: 'url(#' + arrowId + ')' })
										}),
										shown.map((node) =>
											h('g', { key: node.id },
												h('rect', { x: node.x, y: node.y, width: 140, height: 52, rx: 10, fill: 'color-mix(in srgb, currentColor 6%, transparent)', stroke: 'currentColor', strokeOpacity: node.kind === 'task' ? 0.5 : 0.22 }),
												h('text', { x: node.x + 10, y: node.y + 22, fill: 'currentColor', style: { fontSize: 12 } }, String(node.text).slice(0, 14)),
												h('text', { x: node.x + 10, y: node.y + 38, fill: 'currentColor', opacity: 0.6, style: { fontSize: 11 } }, String(node.text).slice(14, 30)),
											),
										),
									),
								),
							),
						),
			)
		}

		function SessionsPage() {
			const feed = useEndpoint('session')
			const [note, setNote] = React.useState('')
			const [text, setText] = React.useState('')
			const [chosen, setChosen] = React.useState({})
			const [newCwd, setNewCwd] = React.useState('')
			const [history, setHistory] = React.useState([])
			const data = feed.data === null ? {} : feed.data
			const sessions = Array.isArray(data.sessions) ? data.sessions : []
			const loadHistory = () => {
				postJson('broadcast', { action: 'history', limit: 10 })
					.then((info) => setHistory(Array.isArray(info.items) ? info.items : []))
					.catch(() => setHistory([]))
			}
			React.useEffect(() => {
				loadHistory()
			}, [])
			const act = (path, body, after) => {
				setNote('')
				postJson(path, body)
					.then((info) => {
						setNote(String(info.message || info.error || ''))
						feed.reload()
						if (typeof after === 'function') after()
					})
					.catch((e) => setNote(String(e)))
			}
			const checked = chosen === null || typeof chosen !== 'object' ? {} : chosen
			const picked = Object.keys(checked).filter((id) => checked[id])
			const toggle = (id) => setChosen({ ...checked, [id]: !checked[id] })
			const send = () => {
				if (text.trim() === '') return
				act('broadcast', { action: 'send', text, targets: picked.length === 0 ? 'all' : picked }, loadHistory)
			}
			const rows = sessions.map((row) =>
				h('div', { key: row.id, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: SOFT } },
					h('input', { type: 'checkbox', checked: checked[row.id] === true, onChange: () => toggle(row.id), disabled: row.self === true }),
					h('span', { style: { fontFamily: 'ui-monospace, monospace', fontSize: size(0.82) } }, row.id),
					h('span', { style: { ...MUTED, fontSize: size(0.8) } }, row.status + (row.self ? '（自己）' : '') + (row.sameWorkspace ? '' : '（别的工作区）')),
				),
			)
			const log = Array.isArray(history) ? history : []
			const historyBox = log.length === 0
				? null
				: h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
					h('div', { style: { ...MUTED, fontSize: size(0.82) } }, '投放记录（最近 ' + log.length + ' 条）'),
					log.map((row, index) => h('div', { key: 'h' + index, style: { fontSize: size(0.82), borderBottom: SOFT, padding: '4px 0' } }, String(row.at || '').slice(0, 19) + '｜' + String(row.text || '').slice(0, 60))),
				)
			return h(
				PageShell,
				{ hint: '会话：列本工作区的活会话，把一条消息投进选中的会话（等于替你在那边的输入框里打字）。不勾选＝投给全部（自己除外）。', error: feed.error, note: note, onRefresh: feed.reload },
				h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, border: SOFT, borderRadius: 10, padding: 10 } },
					h('div', { style: { ...MUTED, fontSize: size(0.82) } }, sessions.length === 0 ? '没有活会话（会话关掉之后只剩历史，这里列不出来）' : '本工作区 ' + sessions.length + ' 个会话，勾选要投的（不勾＝全部，自己除外）'),
					rows,
				),
				h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-start' } },
					h('textarea', { value: text, rows: 3, placeholder: '要投进去的话', onChange: (e) => setText(e.target.value), style: { ...INPUT, flex: '1 1 auto', resize: 'vertical', lineHeight: 1.6 } }),
					h('button', { onClick: send, style: BTN_ON }, '投出去'),
				),
				historyBox,
				h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', borderTop: SOFT, paddingTop: 8 } },
					h('span', { style: { ...MUTED, fontSize: size(0.8) } }, '新建会话（默认关着：会真开一个会话、真花 token）'),
					h('input', { value: newCwd, placeholder: 'cwd（留空＝当前工作区）', onChange: (e) => setNewCwd(e.target.value), style: { ...INPUT, flex: '1 1 auto', maxWidth: 320 } }),
					h('button', { onClick: () => act('session', { action: 'create', cwd: newCwd.trim() === '' ? undefined : newCwd.trim() }, loadHistory), style: BTN }, '新建'),
				),
			)
		}

		function AdvisorPage() {
			const feed = useEndpoint('advisor')
			const [text, setText] = React.useState('')
			const [why, setWhy] = React.useState('')
			const [note, setNote] = React.useState('')
			const data = feed.data === null ? {} : feed.data
			const items = Array.isArray(data.items) ? data.items : []
			const act = (body) => {
				setNote('')
				postJson('advisor', body)
					.then((info) => {
						setNote(String(info.message || info.error || ''))
						feed.reload()
					})
					.catch((e) => setNote(String(e)))
			}
			const rows = items.map((row) =>
				h('div', { key: row.id, style: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 0', borderBottom: SOFT } },
					h('span', { style: { fontFamily: 'ui-monospace, monospace', fontSize: size(0.78), opacity: 0.6 } }, row.id),
					h('div', { style: { flex: 1, minWidth: 0 } },
						h('div', { style: { fontSize: size(0.9), lineHeight: 1.55, overflowWrap: 'anywhere', opacity: row.delivered === true ? 0.55 : 1 } }, row.text),
						h('div', { style: { ...MUTED, fontSize: size(0.74), marginTop: 2 } }, [row.why, row.delivered === true ? '已投递 ' + String(row.deliveredAt || '').slice(0, 19) : '没投'].filter((part) => part !== '').join(' · ')),
					),
					h('button', { onClick: () => act({ action: 'deliver', id: row.id }), disabled: row.delivered === true, style: { ...BTN, opacity: row.delivered === true ? 0.4 : 1 } }, '投进当前会话'),
					h('button', { onClick: () => act({ action: 'drop', id: row.id }), style: { ...BTN, color: DANGER } }, '删'),
				),
			)
			return h(
				PageShell,
				{ hint: '建议投递：先排队，再决定要不要投进当前会话。投递默认关闭（会打断模型思路），同一条只投一次。', error: feed.error, note: note, onRefresh: feed.reload },
				h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, border: SOFT, borderRadius: 10, padding: 10 } },
					h('textarea', { value: text, rows: 2, placeholder: '一条建议（一句话说清要改什么）', onChange: (e) => setText(e.target.value), style: { ...INPUT, resize: 'vertical', lineHeight: 1.6 } }),
					h('div', { style: { display: 'flex', gap: 8 } },
						h('input', { value: why, placeholder: '为什么（可不填）', onChange: (e) => setWhy(e.target.value), style: { ...INPUT, flex: '1 1 auto' } }),
						h('button', { onClick: () => { const body = { action: 'push', text, why }; setText(''); setWhy(''); act(body) }, style: BTN_ON }, '入队'),
					),
				),
				items.length === 0 ? h('div', { style: { ...MUTED, fontSize: size(0.88) } }, '队列是空的。') : h('div', null, rows),
			)
		}
		const SETTINGS_TABS = [
			{ id: 'settings', label: '设置' },
			{ id: 'skills', label: '技能' },
			{ id: 'notify', label: '通知' },
			{ id: 'models', label: '模型' },
			{ id: 'sync', label: '同步' },
			{ id: 'bookmarks', label: '书签' },
			{ id: 'canvas', label: '画板' },
			{ id: 'sessions', label: '会话' },
			{ id: 'advisor', label: '建议' },
		]

		function MemorySettings() {
			const [tab, setTab] = React.useState('settings')
			let body = h(SettingsMemory, null)
			if (tab === 'skills') body = h(SkillsPage, null)
			else if (tab === 'notify') body = h(NotifyPage, null)
			else if (tab === 'models') body = h(ModelsPage, null)
			else if (tab === 'sync') body = h(SyncPage, null)
			else if (tab === 'bookmarks') body = h(BookmarksPage, null)
			else if (tab === 'canvas') body = h(CanvasPage, null)
			else if (tab === 'sessions') body = h(SessionsPage, null)
			else if (tab === 'advisor') body = h(AdvisorPage, null)
			return h(
				'div',
				{ style: { display: 'flex', flexDirection: 'column', gap: 12 } },
				h(
					'div',
					{ style: { display: 'flex', alignItems: 'center', gap: 6, borderBottom: SOFT, paddingBottom: 8 } },
					SETTINGS_TABS.map((item) => h('button', { key: item.id, onClick: () => setTab(item.id), style: tab === item.id ? BTN_ON : BTN }, item.label)),
				),
				body,
			)
		}

		/* ------------------------------------------------------------------ */
		/* 装配                                                                */
		/* ------------------------------------------------------------------ */

		const inject = ['slots']

		function apply(ctx) {
			const disposers = []
			try {
				disposers.push(
					ctx.slots.inject('conversation.view', () =>
						ctx.slots.register({ name: 'conversation.view', id: 'memory-hub', order: 10, label: () => '记忆', inject: (id) => ({ sessionId: id }) }, (props) => h(MemoryPanel, props)),
					),
				)
			} catch (error) {
				console.error('[memory-evolve2] 记忆面板注册失败：', error)
			}
			try {
				disposers.push(
					ctx.slots.inject('conversation.view', () =>
						ctx.slots.register({ name: 'conversation.view', id: 'todo-hub', order: 20, label: () => '待办', inject: (id) => ({ sessionId: id }) }, (props) => h(TodoPanel, props)),
					),
				)
			} catch (error) {
				console.error('[memory-evolve2] 待办面板注册失败：', error)
			}
			try {
				disposers.push(
					ctx.slots.inject('settings.section', () =>
						ctx.slots.register({ name: 'settings.section', id: 'dsh-memory', order: 60, label: () => 'DSH记忆' }, () => h(MemorySettings, null)),
					),
				)
			} catch (error) {
				console.error('[memory-evolve2] 设置分区注册失败：', error)
			}
			ctx.effect(() => () => {
				for (const dispose of disposers.splice(0)) {
					try {
						dispose()
					} catch (error) {
						/* 已经撤掉了 */
					}
				}
			}, 'dsh-memory-evolve2: slots')
		}

		exports.apply = apply
		exports.inject = inject
		return module.exports
	},
})
