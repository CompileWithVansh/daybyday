import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const vanshEmail = process.env.SEED_VANSH_EMAIL;
  const vanshPass = process.env.SEED_VANSH_PASSWORD;
  const pakhiEmail = process.env.SEED_PAKHI_EMAIL;
  const pakhiPass = process.env.SEED_PAKHI_PASSWORD;

  if (!vanshEmail || !vanshPass || !pakhiEmail || !pakhiPass) {
    throw new Error(
      'Missing SEED_VANSH_EMAIL, SEED_VANSH_PASSWORD, SEED_PAKHI_EMAIL, or SEED_PAKHI_PASSWORD environment variables.'
    );
  }

  const vanshPassword = await bcrypt.hash(vanshPass, 12);
  const pakhiPassword = await bcrypt.hash(pakhiPass, 12);

  const vansh = await prisma.user.upsert({
    where: { username: 'vansh' },
    update: {},
    create: {
      username: 'vansh',
      email: vanshEmail.trim().toLowerCase(),
      password: vanshPassword,
      displayName: 'Vansh',
    },
  });

  const pakhi = await prisma.user.upsert({
    where: { username: 'pakhi' },
    update: {},
    create: {
      username: 'pakhi',
      email: pakhiEmail.trim().toLowerCase(),
      password: pakhiPassword,
      displayName: 'Pakhi',
    },
  });

  console.log('Seeded users:', { vanshId: vansh.id, pakhiId: pakhi.id });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
