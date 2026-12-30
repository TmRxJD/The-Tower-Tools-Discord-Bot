import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from 'discord.js'

export type BuildChoice = { id: string; title: string; selected?: boolean }
type Row = ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>

export const BUILD_PAGE_SIZE = 25

export function buildControls(prefix: string, options: {
  choices?: BuildChoice[]
  picker?: string
  page?: number
  multiple?: boolean
  menus?: { id: string; title: string; choices: BuildChoice[]; multiple?:boolean }[]
  buttons: { id: string; title: string; primary?: boolean; success?: boolean }[]
}) {
  const rows: Row[] = []
  const choices = options.choices ?? []
  const page = options.page ?? 0
  const pageChoices = choices.slice(page * BUILD_PAGE_SIZE, (page + 1) * BUILD_PAGE_SIZE)
  const ids: string[] = []
  if (pageChoices.length && options.picker) {
    const id = prefix + ':pick'
    ids.push(id)
    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(id)
        .setPlaceholder(options.picker)
        .setMinValues(options.multiple ? 0 : 1)
        .setMaxValues(options.multiple ? pageChoices.length : 1)
        .setOptions(pageChoices.map((choice, i) => ({
          label: choice.title.trim().slice(0, 100) || 'Unnamed',
          value: String(i),
          default: choice.selected ?? false,
        }))),
    ))
  }
  for (const menu of options.menus ?? []) {
    if (!menu.choices.length) continue
    const id = prefix + ':' + menu.id
    ids.push(id)
    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(menu.title).setMinValues(1).setMaxValues(menu.multiple?menu.choices.length:1)
        .setOptions(menu.choices.map(choice => ({ label: choice.title.slice(0,100), value: choice.id, default: choice.selected ?? false }))),
    ))
  }
  const buttons = [...options.buttons]
  if (page > 0) buttons.push({ id: 'prev', title: 'Previous' })
  if ((page + 1) * BUILD_PAGE_SIZE < choices.length) buttons.push({ id: 'next', title: 'Next' })
  if (buttons.length) {
    const components=buttons.map(button => {
      const id = prefix + ':' + button.id
      ids.push(id)
      return new ButtonBuilder().setCustomId(id).setLabel(button.title)
        .setStyle(button.success ? ButtonStyle.Success : button.primary ? ButtonStyle.Primary : ButtonStyle.Secondary)
    })
    for(let offset=0;offset<components.length;offset+=5)rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(components.slice(offset,offset+5)))
  }
  return { rows, ids, pageChoices }
}
