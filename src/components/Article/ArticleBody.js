import React from 'react';
import { renderMarkdownInto } from '../../markdown';

// The rendered article body. It is inserted as DOM nodes rather than through
// dangerouslySetInnerHTML so that the browser parses the HTML only once (see
// src/markdown.js), and only again when the body changes.
class ArticleBody extends React.Component {
  constructor(props) {
    super(props);
    this.el = React.createRef();
  }

  componentDidMount() {
    renderMarkdownInto(this.el.current, this.props.body);
  }

  componentDidUpdate(prevProps) {
    if (prevProps.body !== this.props.body) {
      renderMarkdownInto(this.el.current, this.props.body);
    }
  }

  render() {
    return <div ref={this.el}></div>;
  }
}

export default ArticleBody;
