import type { SendEmailOptions } from 'payload'

const clickTrackingSettings = {
  enable: 0,
  enable_text: false,
}

type SMTPAPISettings = Record<string, unknown> & {
  filters?: Record<string, unknown> & {
    clicktrack?: Record<string, unknown> & { settings?: Record<string, unknown> }
  }
}

export const disableSendGridClickTracking = (message: SendEmailOptions): SendEmailOptions => {
  const headers = { ...message.headers }
  const existingHeaderName = Object.keys(headers).find(
    (name) => name.toLowerCase() === 'x-smtpapi',
  )
  const existingHeader = existingHeaderName ? headers[existingHeaderName] : undefined
  let existingSettings: SMTPAPISettings = {}

  if (existingHeader) {
    try {
      const parsed = JSON.parse(String(existingHeader))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingSettings = parsed as SMTPAPISettings
      }
    } catch {
      // Ignore an invalid SMTPAPI header so it cannot block transactional mail.
    }
  }

  if (existingHeaderName) delete headers[existingHeaderName]

  headers['X-SMTPAPI'] = JSON.stringify({
    ...existingSettings,
    filters: {
      ...existingSettings.filters,
      clicktrack: {
        ...existingSettings.filters?.clicktrack,
        settings: {
          ...existingSettings.filters?.clicktrack?.settings,
          ...clickTrackingSettings,
        },
      },
    },
  })

  return { ...message, headers }
}
