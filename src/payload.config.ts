import { s3Storage } from '@payloadcms/storage-s3'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { nodemailerAdapter } from '@payloadcms/email-nodemailer'

import sharp from 'sharp' // sharp-import
import { readFile } from 'fs/promises'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'

import { ActivityItems } from './collections/ActivityItems'
import { Badges } from './collections/Badges'
import { Categories } from './collections/Categories'
import { Comments } from './collections/Comments'
import { CohortCommitments } from './collections/CohortCommitments'
import { Cohorts } from './collections/Cohorts'
import { ContentReactions } from './collections/ContentReactions'
import { ContributionRequests } from './collections/ContributionRequests'
import { DailyBriefs } from './collections/DailyBriefs'
import { DailyEngagements } from './collections/DailyEngagements'
import { Events } from './collections/Events'
import { FeedbackSubmissions } from './collections/FeedbackSubmissions'
import { Inquiries } from './collections/Inquiries'
import { Media } from './collections/Media'
import { Modules } from './collections/Modules'
import { NewsletterCampaigns } from './collections/NewsletterCampaigns'
import { NotificationPreferences } from './collections/NotificationPreferences'
import { Notifications } from './collections/Notifications'
import { PageCopy } from './collections/PageCopy'
import { Pages } from './collections/Pages'
import { PointEvents } from './collections/PointEvents'
import { Profiles } from './collections/Profiles'
import { ProfileBadges } from './collections/ProfileBadges'
import { ProfileRoles } from './collections/ProfileRoles'
import { ProfileSkills } from './collections/ProfileSkills'
import { Projects } from './collections/Projects'
import { Posts } from './collections/Posts'
import { SponsorInquiries } from './collections/SponsorInquiries'
import { Spotlights } from './collections/Spotlights'
import { SignupAttempts } from './collections/SignupAttempts'
import { Threads } from './collections/Threads'
import { Users } from './collections/Users'
import { WikiPages } from './collections/WikiPages'
import { WikiTopics } from './collections/WikiTopics'
import { Footer } from './Footer/config'
import { Header } from './Header/config'
import { disableSendGridClickTracking } from './email/disableSendGridClickTracking'
import { plugins } from './plugins'
import { isS3MediaStorage, mediaS3Config, PORTAL_MEDIA_PREFIX } from './media/storage'
import { protectedMediaDelivery } from './media/delivery'
import { maximumUploadBytes } from './media/policy'
import { defaultLexical } from '@/fields/defaultLexical'
import { getServerSideURL } from './utilities/getURL'
import { protectUserRelationships } from './utilities/protectUserRelationships'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)
const rootDir = path.resolve(dirname, '..')
const mediaS3 = mediaS3Config()
const portalOpsSkillDir = path.resolve(rootDir, '.agents/skills/portal-ops-skill')
const portalOpsSkill = {
  aliases: ['portal-memory-publisher'],
  description:
    'Operate the Portal CMS safely, including cohort setup, sessions, posts, wiki pages, briefs, projects, copy, and memory updates.',
  name: 'portal-ops-skill',
  route: '/api/portal/skills/portal-ops-skill',
  version: '6',
}

const getPortalOpsSkillResponse = async () => {
  const [skill, modelReference, exampleMapping] = await Promise.all([
    readFile(path.join(portalOpsSkillDir, 'SKILL.md'), 'utf8'),
    readFile(path.join(portalOpsSkillDir, 'references/portal-cms-model.md'), 'utf8'),
    readFile(path.join(portalOpsSkillDir, 'references/example-digest-mapping.md'), 'utf8'),
  ])

  return Response.json({
    aliases: portalOpsSkill.aliases,
    description: portalOpsSkill.description,
    name: portalOpsSkill.name,
    version: portalOpsSkill.version,
    files: {
      'SKILL.md': skill,
      'references/portal-cms-model.md': modelReference,
      'references/example-digest-mapping.md': exampleMapping,
    },
  })
}

export default buildConfig({
  // Limit the buffered file before validation and reject truncated media in the upload hook.
  bodyParser: { limits: { files: 1, fileSize: maximumUploadBytes + 1, parts: 32 } },
  admin: {
    components: {
      // The `BeforeLogin` component renders a message that you see while logging into your admin panel.
      // Feel free to delete this at any time. Simply remove the line below and the import `BeforeLogin` statement on line 15.
      beforeLogin: ['@/components/BeforeLogin'],
      // The `BeforeDashboard` component renders the 'welcome' block that you see after logging into your admin panel.
      // Feel free to delete this at any time. Simply remove the line below and the import `BeforeDashboard` statement on line 15.
      beforeDashboard: ['@/components/BeforeDashboard'],
      graphics: {
        Icon: '@/components/AdminGraphics/AdminIcon',
        Logo: '@/components/AdminGraphics/AdminLogo',
      },
    },
    importMap: {
      baseDir: path.resolve(dirname),
    },
    user: Users.slug,
    livePreview: {
      breakpoints: [
        {
          label: 'Mobile',
          name: 'mobile',
          width: 375,
          height: 667,
        },
        {
          label: 'Tablet',
          name: 'tablet',
          width: 768,
          height: 1024,
        },
        {
          label: 'Desktop',
          name: 'desktop',
          width: 1440,
          height: 900,
        },
      ],
    },
  },
  // This config helps us configure global or default features that the other editors can inherit
  editor: defaultLexical,
  email: process.env.SENDGRID_API_KEY
    ? nodemailerAdapter({
        defaultFromAddress: process.env.EMAIL_FROM_ADDRESS || 'noreply@raidguild.org',
        defaultFromName: process.env.EMAIL_FROM_NAME || 'RaidGuild Portal',
        transportOptions: {
          auth: {
            pass: process.env.SENDGRID_API_KEY,
            user: 'apikey',
          },
          host: 'smtp.sendgrid.net',
          port: 587,
          secure: false,
        },
      }).then((adapter) => ({ payload }) => {
        const initialized = adapter({ payload })
        return {
          ...initialized,
          sendEmail: (message) => initialized.sendEmail(disableSendGridClickTracking(message)),
        }
      })
    : undefined,
  db: postgresAdapter({
    // These internal tables are owned by the inquiry migration, not Payload schema push.
    tablesFilter: ['!inquiry_rate_limits', '!inquiry_challenge_tokens'],
    pool: {
      connectionString: process.env.DATABASE_URI || '',
    },
  }),
  collections: [
    Pages,
    Posts,
    ActivityItems,
    DailyBriefs,
    DailyEngagements,
    Cohorts,
    CohortCommitments,
    Events,
    PointEvents,
    Projects,
    ContributionRequests,
    Threads,
    Badges,
    ProfileBadges,
    Modules,
    NewsletterCampaigns,
    WikiPages,
    WikiTopics,
    Spotlights,
    Notifications,
    NotificationPreferences,
    FeedbackSubmissions,
    ContentReactions,
    SignupAttempts,
    PageCopy,
    Profiles,
    ProfileSkills,
    ProfileRoles,
    Inquiries,
    SponsorInquiries,
    Media,
    Categories,
    Users,
    Comments,
  ],
  cors: [getServerSideURL()].filter(Boolean),
  globals: [Header, Footer],
  plugins: [
    ...plugins,
    s3Storage({
      alwaysInsertFields: true,
      enabled: isS3MediaStorage(),
      collections: { media: { prefix: PORTAL_MEDIA_PREFIX } },
      bucket: mediaS3?.bucket || '',
      config: mediaS3
        ? {
            endpoint: mediaS3.endpoint,
            region: mediaS3.region,
            credentials: mediaS3.credentials,
            forcePathStyle: process.env.MEDIA_S3_FORCE_PATH_STYLE === 'true',
          }
        : {},
    }),
    protectedMediaDelivery,
  ],
  endpoints: [
    {
      path: '/health',
      method: 'get',
      handler: async (req) => {
        return new Response('OK', { status: 200 })
      },
    },
    {
      path: '/portal/skills',
      method: 'get',
      handler: async () => {
        return Response.json({
          skills: [portalOpsSkill],
        })
      },
    },
    {
      path: '/portal/skills/portal-ops-skill',
      method: 'get',
      handler: getPortalOpsSkillResponse,
    },
    {
      path: '/portal/skills/portal-memory-publisher',
      method: 'get',
      handler: getPortalOpsSkillResponse,
    },
  ],
  secret: process.env.PAYLOAD_SECRET,
  sharp,
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
}).then(protectUserRelationships)
