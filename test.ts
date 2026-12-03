import axios from 'axios';
axios.get('https://web.archive.org/web/2/https://medium.com/data-science-at-microsoft/how-large-language-models-work-91c362f5b78f')
  .then(res => {
    const html = res.data;
    console.log(html.includes('<article>') || html.includes('data-science-at-microsoft'));
  })
  .catch(err => console.log('ERROR', err.message));
