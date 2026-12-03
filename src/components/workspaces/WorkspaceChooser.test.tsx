import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceStore, type WorkspaceView } from '../../lib/workspaceRuntime'
import WorkspaceChooser from './WorkspaceChooser'

const selectView = vi.fn(async (view: WorkspaceView) => {
  useWorkspaceStore.setState({ view })
  return true
})

beforeEach(() => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
  useWorkspaceStore.setState({
    status: 'ready',
    registry: { version: 1, legacyRole: 'personal', secondaryId: 'team-id', personalColor: 'teal' },
    view: 'personal',
    activeId: 'legacy',
    switching: false,
    selectView,
  })
})

afterEach(() => {
  selectView.mockClear()
})

const shortcut = { key: 'S', ctrlKey: true, shiftKey: true }

it('opens from the shortcut on the current workspace and chooses by letter', async () => {
  render(<WorkspaceChooser narrow={false} shortcutEnabled />)
  const trigger = screen.getByRole('button', { name: 'Change workspace · Personal' })

  act(() => { fireEvent.keyDown(window, shortcut) })
  const personal = await screen.findByRole('menuitemradio', { name: /Personal/ })
  await waitFor(() => expect(personal).toHaveFocus())
  expect(personal).toHaveAttribute('aria-checked', 'true')
  expect(trigger).toHaveAttribute('aria-expanded', 'true')

  fireEvent.keyDown(personal, { key: '2' })
  expect(selectView).not.toHaveBeenCalled()
  fireEvent.keyDown(personal, { key: 'T' })
  await waitFor(() => expect(selectView).toHaveBeenCalledWith('team'))
  expect(screen.queryByRole('menu')).toBeNull()
  await waitFor(() => expect(trigger).toHaveFocus())
  expect(await screen.findByRole('button', { name: 'Change workspace · Team' })).toBe(trigger)
})

it('moves with arrows, closes on Escape without switching, and ignores repeats and composition', async () => {
  render(<WorkspaceChooser narrow={false} shortcutEnabled />)
  const trigger = screen.getByRole('button', { name: 'Change workspace · Personal' })

  fireEvent.keyDown(window, { ...shortcut, repeat: true })
  fireEvent.keyDown(window, { ...shortcut, isComposing: true })
  fireEvent.keyDown(window, { ...shortcut, key: '>', code: 'Period' })
  expect(screen.queryByRole('menu')).toBeNull()

  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  const personal = await screen.findByRole('menuitemradio', { name: /Personal/ })
  await waitFor(() => expect(personal).toHaveFocus())
  fireEvent.keyDown(personal, { key: 'ArrowUp' })
  expect(screen.getByRole('menuitemradio', { name: /All/ })).toHaveFocus()

  fireEvent.keyDown(screen.getByRole('menuitemradio', { name: /All/ }), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  await waitFor(() => expect(trigger).toHaveFocus())
  expect(selectView).not.toHaveBeenCalled()

  // The menu is a single Tab stop: Tab moves on and closes it.
  fireEvent.click(trigger)
  const reopened = await screen.findByRole('menuitemradio', { name: /Personal/ })
  expect(screen.getByRole('menuitemradio', { name: /Team/ })).toHaveAttribute('tabindex', '-1')
  fireEvent.keyDown(reopened, { key: 'Tab' })
  expect(screen.queryByRole('menu')).toBeNull()
})
