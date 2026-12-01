import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceStore } from '../../lib/workspaceRuntime'
import WorkspacesSection from './WorkspacesSection'

const activate = vi.fn(async () => true)
const updatePersonalColor = vi.fn(async () => undefined)

beforeEach(() => {
  activate.mockClear()
  updatePersonalColor.mockClear()
  useWorkspaceStore.setState({
    status: 'ready',
    registry: null,
    view: 'personal',
    activeId: 'legacy',
    switching: false,
    updatePersonalColor,
  })
})

const view = (role: 'personal' | 'team' | null, editable: boolean) => (
  <MemoryRouter>
    <WorkspacesSection role={role} refreshKey="" readyToEdit={editable} onActivate={activate}>
      <p>Sync controls</p>
    </WorkspacesSection>
  </MemoryRouter>
)

it('opens a workspace overview without activating it', () => {
  render(view(null, false))
  const team = screen.getByRole('link', { name: /^Team/ })
  expect(team).toHaveAttribute('href', '/settings?workspace=team')
  fireEvent.click(team)
  expect(activate).not.toHaveBeenCalled()
  expect(screen.queryByText('Sync controls')).toBeNull()
})

it('requires explicit activation before exposing the other workspace controls', async () => {
  render(view('team', false))
  expect(screen.queryByText('Sync controls')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Switch to Team' }))
  await waitFor(() => expect(activate).toHaveBeenCalledWith('team'))
})

it('shows controls for the open notebook and saves the Personal colour', async () => {
  render(view('personal', true))
  expect(screen.getByText('Sync controls')).toBeInTheDocument()
  const color = screen.getByRole('button', { name: /^Change Personal color/ })
  expect(screen.queryByRole('radio', { name: 'Green' })).toBeNull()
  fireEvent.click(color)
  expect(screen.getByRole('radio', { name: 'Green' })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'Purple' }))
  await waitFor(() => expect(updatePersonalColor).toHaveBeenCalledWith('purple'))
  fireEvent.keyDown(screen.getByRole('radio', { name: 'Purple' }), { key: 'Escape' })
  expect(color).toHaveFocus()
  expect(color).toHaveAttribute('aria-expanded', 'false')
})
